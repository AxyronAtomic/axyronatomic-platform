"""Persistent checkpoint/storage interface for resumable staged training.

Design goals (local/offline implementation, no paid services required):
- Keep checkpoints, pointers, manifests, and budget/session ledgers on durable
  storage outside ephemeral GPU instances.
- Provide an S3-compatible backend interface (AWS S3 or S3-compatible endpoints
  such as MinIO/R2) configurable via environment/CLI without provisioning or
  spending money in this environment.
- Support local-directory mirroring for verification/tests.
- Fail closed on verification mismatches when explicitly requested.

This module does not contact GPU.ai and does not create cloud resources.

Security/integrity notes (audit, local implementation):
- Credentials: never logged/stored by this module; relies on standard AWS env/
  profile/role resolution of boto3/aws-cli. Operators must supply least-privilege
  credentials and protect env/credential files.
- In transit: S3 endpoints should use HTTPS (boto3 verifies TLS by default for
  AWS endpoints). Custom `s3_endpoint_url` security depends on endpoint/operator
  configuration and is not verified here.
- At rest/encryption/versioning: backend bucket/object policies, SSE/KMS, and
  bucket versioning are provider-side configuration; this module cannot enforce
  them and does not claim them enabled.
- Integrity: local mirror sync can verify SHA-256 manifests; remote S3 upload
  paths can be verified by explicit download+SHA-256 compare via `restore_path`.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Iterable


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


@dataclass
class StorageConfig:
    backend: str = "none"  # none|local|s3
    local_mirror_dir: str | None = None
    s3_uri: str | None = None  # s3://bucket/prefix
    s3_endpoint_url: str | None = None
    s3_region: str | None = None
    verify_on_sync: bool = True
    enabled: bool = False

    @classmethod
    def from_env(cls) -> "StorageConfig":
        backend = (os.environ.get("AXYRON_PERSISTENT_BACKEND") or "none").strip().lower()
        local = os.environ.get("AXYRON_PERSISTENT_LOCAL_DIR") or None
        s3_uri = os.environ.get("AXYRON_PERSISTENT_S3_URI") or None
        endpoint = os.environ.get("AXYRON_S3_ENDPOINT_URL") or None
        region = os.environ.get("AXYRON_S3_REGION") or os.environ.get("AWS_REGION") or None
        verify = (os.environ.get("AXYRON_PERSISTENT_VERIFY") or "1").strip() not in ("0", "false", "False")
        enabled = backend in ("local", "s3") or bool(local or s3_uri)
        if backend == "none" and local:
            backend = "local"
        if backend == "none" and s3_uri:
            backend = "s3"
        return cls(backend=backend, local_mirror_dir=local, s3_uri=s3_uri,
                   s3_endpoint_url=endpoint, s3_region=region, verify_on_sync=verify, enabled=enabled)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class PersistentStorage:
    def __init__(self, config: StorageConfig):
        self.config = config

    @classmethod
    def from_env_or_args(cls, *, backend=None, local_mirror_dir=None, s3_uri=None,
                         s3_endpoint_url=None, s3_region=None, verify_on_sync=True) -> "PersistentStorage":
        cfg = StorageConfig.from_env()
        if backend is not None:
            cfg.backend = str(backend)
        if local_mirror_dir is not None:
            cfg.local_mirror_dir = local_mirror_dir
        if s3_uri is not None:
            cfg.s3_uri = s3_uri
        if s3_endpoint_url is not None:
            cfg.s3_endpoint_url = s3_endpoint_url
        if s3_region is not None:
            cfg.s3_region = s3_region
        cfg.verify_on_sync = bool(verify_on_sync)
        cfg.enabled = cfg.backend in ("local", "s3")
        return cls(cfg)

    @property
    def enabled(self) -> bool:
        return bool(self.config.enabled and self.config.backend in ("local", "s3"))



    def validate_remote(self, remote_uri: str, *, local_reference_path: str | None = None) -> dict[str, Any]:
        """Remote validation: list/download and compare SHA-256 manifest.

        For S3 URIs this performs a download to temp and hash comparison (strong validation).
        This may transfer data; use intentionally. Returns structured result (does not raise
        on integrity mismatch/missing remote; callers can enforce fail-closed policy).
        """
        if remote_uri.startswith("s3://"):
            import tempfile
            name = os.path.basename(remote_uri.rstrip("/"))
            with tempfile.TemporaryDirectory(prefix="axyron-s3val-") as td:
                dest = os.path.join(td, name)
                if local_reference_path and os.path.isdir(local_reference_path):
                    os.makedirs(dest, exist_ok=True)
                ref_manifest = self._manifest_for_path(local_reference_path) if local_reference_path else None
                try:
                    rep = self.restore_path(remote_uri, dest, verify_against=ref_manifest)
                    return {"ok": bool(rep.get("ok")), "verified": rep.get("verified"), "remote": remote_uri, "manifest": rep.get("manifest")}
                except Exception as e:
                    return {"ok": False, "verified": False, "remote": remote_uri, "error": f"{type(e).__name__}:{e}"}
        if local_reference_path and os.path.exists(local_reference_path):
            # treat remote_uri as local mirror name/path compare
            man = self._manifest_for_path(local_reference_path)
            return {"ok": True, "verified": None, "manifest": man}
        return {"ok": False, "reason": "unsupported_remote"}

    def sync_path_with_recovery(self, local_path: str, *, name: str | None = None, max_attempts: int = 3) -> dict[str, Any]:
        """Idempotent sync with re-attempts for interrupted transfers/failures.

        Safe to re-run: S3 uploads overwrite same keys and final remote validation
        confirms SHA-256 manifest match. This provides recovery from interrupted
        transfers by retrying until a verified state is reached or attempts exhausted.
        """
        last = None
        for i in range(1, max_attempts + 1):
            try:
                rep = self.sync_path(local_path, name=name)
                rep["recovery_attempt"] = i
                if rep.get("ok") and (rep.get("verified") or not self.config.verify_on_sync):
                    return rep
                last = rep
            except Exception as e:
                last = {"ok": False, "error": f"{type(e).__name__}:{e}", "recovery_attempt": i}
        if last is None:
            last = {"ok": False, "error": "sync_not_attempted"}
        return last

    def _iter_files(self, path: str) -> Iterable[tuple[str, str]]:
        p = Path(path)
        if p.is_file():
            yield p.name, str(p)
            return
        if p.is_dir():
            base = str(p)
            for root, _dirs, files in os.walk(base):
                for name in files:
                    full = os.path.join(root, name)
                    rel = os.path.relpath(full, base).replace(os.sep, "/")
                    yield rel, full

    def _manifest_for_path(self, path: str) -> dict[str, Any]:
        files = []
        for rel, full in sorted(self._iter_files(path)):
            files.append({"path": rel, "sha256": sha256_file(full), "bytes": os.path.getsize(full)})
        return {"format": "axyron-persistent-sync-manifest-v1", "files": files}

    def sync_path(self, local_path: str, *, name: str | None = None) -> dict[str, Any]:
        """Sync a file/dir to configured durable backend. Returns report (never spends money)."""
        report = {"ok": False, "backend": self.config.backend, "local_path": local_path, "actions": []}
        if not self.enabled:
            report.update({"ok": True, "skipped": True, "reason": "persistent_storage_disabled"})
            return report
        if not os.path.exists(local_path):
            raise FileNotFoundError(local_path)
        name = name or os.path.basename(os.path.abspath(local_path.rstrip("/")))
        manifest = self._manifest_for_path(local_path)
        if not os.path.isdir(local_path):
            source_name = os.path.basename(os.path.abspath(local_path.rstrip("/")))
            if name != source_name:
                # A deliberate remote-name alias (for example the public
                # checkpoint manifest) must be verified under its destination
                # name, not the local source basename.
                manifest = {
                    **manifest,
                    "files": [
                        {"path": name, "sha256": entry["sha256"], "bytes": entry["bytes"]}
                        for entry in manifest["files"]
                    ],
                }
        if self.config.backend == "local":
            if not self.config.local_mirror_dir:
                raise ValueError("persistent_local_mirror_dir_required")
            dest = os.path.join(self.config.local_mirror_dir, name)
            os.makedirs(self.config.local_mirror_dir, exist_ok=True)
            tmp = dest + ".sync-tmp"
            if os.path.exists(tmp):
                shutil.rmtree(tmp) if os.path.isdir(tmp) else os.unlink(tmp)
            if os.path.isdir(local_path):
                shutil.copytree(local_path, tmp)
                # A directory cannot be replaced atomically by rename over an
                # existing non-empty directory. Move the old tree aside first,
                # then publish the complete new tree, restoring the old one if
                # the final rename fails. Readers see either the old or the new
                # tree, never a partially copied directory.
                backup = dest + ".sync-old"
                if os.path.exists(backup):
                    shutil.rmtree(backup) if os.path.isdir(backup) else os.unlink(backup)
                had_dest = os.path.exists(dest)
                if had_dest:
                    os.replace(dest, backup)
                try:
                    os.replace(tmp, dest)
                except Exception:
                    if had_dest and not os.path.exists(dest):
                        os.replace(backup, dest)
                    raise
                if had_dest:
                    shutil.rmtree(backup) if os.path.isdir(backup) else os.unlink(backup)
            else:
                shutil.copy2(local_path, tmp)
                os.replace(tmp, dest)
            report["actions"].append({"op": "local_mirror", "dest": dest})
            if self.config.verify_on_sync:
                mirrored = self._manifest_for_path(dest)
                if mirrored["files"] != manifest["files"]:
                    raise ValueError("persistent_local_verify_mismatch")
                report["verified"] = True
            report.update({"ok": True, "manifest": manifest})
            return report
        if self.config.backend == "s3":
            if not self.config.s3_uri or not self.config.s3_uri.startswith("s3://"):
                raise ValueError("persistent_s3_uri_required")
            dest_uri = self.config.s3_uri.rstrip("/") + "/" + name
            # Try boto3 first (with retries/multipart), then aws cli. No install/provisioning performed here.
            uploaded = False
            upload_errors = []
            max_attempts = 3
            for attempt in range(1, max_attempts + 1):
                try:
                    import boto3  # type: ignore
                    from botocore.config import Config  # type: ignore
                    from boto3.s3.transfer import TransferConfig  # type: ignore
                    from urllib.parse import urlparse
                    parsed = urlparse(self.config.s3_uri)
                    bucket = parsed.netloc
                    prefix = parsed.path.lstrip("/").rstrip("/")
                    # Conservative retry config for transient/network failures (simulated in tests).
                    bcfg = Config(retries={"max_attempts": 5, "mode": "standard"}, connect_timeout=10, read_timeout=60)
                    session = boto3.session.Session(region_name=self.config.s3_region)
                    client = session.client("s3", endpoint_url=self.config.s3_endpoint_url, config=bcfg)
                    # Multipart thresholds kept modest; for large checkpoint dirs/files boto3 will multipart automatically.
                    tcfg = TransferConfig(multipart_threshold=8 * 1024 * 1024, multipart_chunksize=8 * 1024 * 1024,
                                          max_concurrency=4, use_threads=True)
                    if os.path.isdir(local_path):
                        for rel, full in self._iter_files(local_path):
                            key = "/".join([p for p in [prefix, name, rel] if p])
                            client.upload_file(full, bucket, key, Config=tcfg)
                    else:
                        key = "/".join([p for p in [prefix, name] if p])
                        client.upload_file(local_path, bucket, key, Config=tcfg)
                    uploaded = True
                    report["actions"].append({"op": "s3_boto3_upload", "dest": dest_uri, "attempt": attempt, "multipart_config": True})
                    break
                except Exception as e:
                    upload_errors.append(f"attempt{attempt}:{type(e).__name__}:{e}")
                    report["actions"].append({"op": "s3_boto3_upload_failed", "attempt": attempt, "error": f"{type(e).__name__}:{e}"})
            if not uploaded:
                # Fallback: aws cli sync/cp. Retries handled by caller-level re-sync; interrupted transfers can be
                # recovered by re-running sync (idempotent for same content, best-effort).
                cmd = ["aws", "s3", "sync" if os.path.isdir(local_path) else "cp", local_path, dest_uri]
                if not os.path.isdir(local_path):
                    cmd = ["aws", "s3", "cp", local_path, dest_uri]
                if self.config.s3_endpoint_url:
                    cmd += ["--endpoint-url", self.config.s3_endpoint_url]
                try:
                    proc = subprocess.run(cmd, capture_output=True, text=True)
                except Exception as e:
                    raise RuntimeError(f"persistent_s3_sync_failed:{type(e).__name__}:{e};boto3={upload_errors}") from e
                if proc.returncode != 0:
                    raise RuntimeError(f"persistent_s3_sync_failed:aws_cli_rc={proc.returncode}:{(proc.stderr or proc.stdout)[-400:]};boto3={upload_errors}")
                report["actions"].append({"op": "s3_aws_cli", "dest": dest_uri, "cmd": cmd[:4]})
            if self.config.verify_on_sync:
                # Download back into a temp area and verify SHA-256 manifest (remote validation).
                import tempfile
                try:
                    with tempfile.TemporaryDirectory(prefix="axyron-s3verify-") as td:
                        if os.path.isdir(local_path):
                            verify_dest = os.path.join(td, name)
                            os.makedirs(verify_dest, exist_ok=True)
                        else:
                            verify_dest = td  # file downloaded as td/<basename>
                        v = self.restore_path(dest_uri, verify_dest, verify_against=manifest)
                    report["verified"] = bool(v.get("verified"))
                    report["verification"] = {k: v.get(k) for k in ("ok","verified","actions") if k in v}
                except Exception as e:
                    report["verified"] = False
                    report["verification_error"] = f"{type(e).__name__}:{e}"
                    raise
            else:
                report.update({"verified": False, "verification_note": "remote_hash_verify_skipped"})
            report.update({"ok": True, "manifest": manifest, "remote": dest_uri})
            return report
        raise ValueError(f"unsupported_persistent_backend:{self.config.backend}")

    def sync_checkpoint_artifacts(self, output_dir: str, checkpoint_path: str | None = None) -> dict[str, Any]:
        """Sync key resumable artifacts from output_dir (and checkpoint target if given).

        Payload/generation data is uploaded before the pointer that references it,
        so an interrupted sync cannot publish a pointer to unavailable data. For
        public symlink checkpoints the generation manifest is also uploaded under
        the public checkpoint name, because object stores materialize symlinks as
        regular files and the restored public file needs a sibling manifest.
        """
        if not self.enabled:
            return {"ok": True, "skipped": True}
        state_targets = []
        payload_targets = []
        pointer_targets = []

        def add(bucket, path, name=None):
            if path and os.path.exists(path):
                bucket.append((path, name))

        # always sync session/budget state and ledgers if present
        for name in ("session_state.json", "budget_session_state.json", "budget_ledger.jsonl", "run_metadata.json", "stream-plan.json", "lineage.json"):
            add(state_targets, os.path.join(output_dir, name))
        if checkpoint_path:
            if checkpoint_path.endswith(".dcp.json"):
                try:
                    with open(checkpoint_path, "r", encoding="utf-8") as f:
                        ptr = json.load(f)
                    dcp_dir = ptr.get("dcp_dir")
                    if isinstance(dcp_dir, str):
                        add(payload_targets, dcp_dir)
                except Exception:
                    pass
                add(pointer_targets, checkpoint_path)
            elif checkpoint_path.endswith(".pt"):
                if os.path.islink(checkpoint_path):
                    try:
                        link_target = os.readlink(checkpoint_path)
                        resolved = os.path.realpath(checkpoint_path)
                        add(payload_targets, resolved)
                        m2 = resolved + ".manifest.json"
                        add(payload_targets, m2)
                        # Restored object stores hold a regular public file; give
                        # it the manifest name the loader expects next to it.
                        add(payload_targets, m2, name=os.path.basename(checkpoint_path) + ".manifest.json")
                        # include generation store directory so pointer remains valid
                        if not os.path.isabs(link_target):
                            gen_dir = os.path.join(os.path.dirname(checkpoint_path), os.path.dirname(os.path.normpath(link_target)))
                            add(payload_targets, gen_dir)
                    except Exception:
                        pass
                    add(pointer_targets, checkpoint_path)
                else:
                    add(payload_targets, checkpoint_path)
                    add(payload_targets, checkpoint_path + ".manifest.json")
            else:
                add(payload_targets, checkpoint_path)
        targets = state_targets + payload_targets + pointer_targets
        # de-dup while keeping deliberate name overrides
        seen = set(); uniq = []
        for t, name in targets:
            key = (os.path.abspath(t), name)
            if key not in seen:
                seen.add(key); uniq.append((t, name))
        results = []
        for t, name in uniq:
            try:
                results.append(self.sync_path(t, name=name))
            except Exception as e:
                results.append({"ok": False, "path": t, "error": f"{type(e).__name__}:{e}"})
        ok = all(r.get("ok") for r in results)
        return {"ok": ok, "results": results}

    def _s3_client(self):
        try:
            import boto3  # type: ignore
        except Exception as e:
            raise RuntimeError(f"s3_client_unavailable:{type(e).__name__}:{e}") from e
        session = boto3.session.Session(region_name=self.config.s3_region)
        return session.client("s3", endpoint_url=self.config.s3_endpoint_url)

    def _parse_s3_uri(self, uri: str):
        from urllib.parse import urlparse
        p = urlparse(uri)
        if p.scheme != "s3" or not p.netloc:
            raise ValueError("invalid_s3_uri")
        return p.netloc, p.path.lstrip("/")

    def restore_path(self, remote: str, dest_path: str | None = None, *, verify_against: dict | None = None) -> dict[str, Any]:
        """Download from S3/local mirror and optionally verify SHA-256 manifest.

        `remote` may be an s3:// URI or a name within local mirror dir.
        """
        report = {"ok": False, "remote": remote, "actions": []}
        if remote.startswith("s3://"):
            bucket, key_prefix = self._parse_s3_uri(remote.rstrip("/"))
            if dest_path is None:
                raise ValueError("dest_path_required_for_s3_restore")
            os.makedirs(os.path.dirname(os.path.abspath(dest_path)) or ".", exist_ok=True)
            client = self._s3_client()
            # If prefix points to a single object, download it; else download all under prefix/
            is_dir_like = False
            try:
                head = client.head_object(Bucket=bucket, Key=key_prefix)
                is_dir_like = False
            except Exception:
                is_dir_like = True
            if not is_dir_like:
                # if dest_path is an existing directory, download file inside it with basename
                if os.path.isdir(dest_path):
                    target = os.path.join(dest_path, os.path.basename(key_prefix.rstrip("/")))
                else:
                    target = dest_path
                os.makedirs(os.path.dirname(os.path.abspath(target)) or ".", exist_ok=True)
                tmp = target + ".dl-tmp"
                client.download_file(bucket, key_prefix, tmp)
                os.replace(tmp, target)
                dest_path = target
                report["actions"].append({"op": "s3_download_file", "bucket": bucket, "key": key_prefix, "dest": target})
            else:
                # list and download all
                if os.path.exists(dest_path) and not os.path.isdir(dest_path):
                    os.unlink(dest_path)
                if not os.path.isdir(dest_path):
                    os.makedirs(dest_path, exist_ok=True)
                paginator = client.get_paginator("list_objects_v2")
                found = False
                for page in paginator.paginate(Bucket=bucket, Prefix=key_prefix.rstrip("/") + "/"):
                    for obj in page.get("Contents", []) or []:
                        found = True
                        k = obj["Key"]
                        rel = k[len(key_prefix.rstrip("/") + "/"):]
                        if not rel:
                            continue
                        out = os.path.join(dest_path, rel.replace("/", os.sep))
                        os.makedirs(os.path.dirname(out), exist_ok=True)
                        client.download_file(bucket, k, out)
                # allow single-object prefixes without trailing slash behavior
                if not found:
                    # try exact key as file into dest_path dir/name
                    name = os.path.basename(key_prefix.rstrip("/"))
                    out = dest_path if not os.path.isdir(dest_path) else os.path.join(dest_path, name)
                    try:
                        client.download_file(bucket, key_prefix, out)
                        found = True
                    except Exception:
                        pass
                if not found:
                    raise FileNotFoundError(f"s3_object_not_found:{remote}")
                report["actions"].append({"op": "s3_download_prefix", "bucket": bucket, "prefix": key_prefix, "dest": dest_path})
        else:
            # local mirror name
            if not self.config.local_mirror_dir:
                raise ValueError("persistent_local_mirror_dir_required")
            src = os.path.join(self.config.local_mirror_dir, remote)
            if not os.path.exists(src):
                raise FileNotFoundError(src)
            if dest_path is None:
                dest_path = src
            else:
                if os.path.exists(dest_path):
                    shutil.rmtree(dest_path) if os.path.isdir(dest_path) else os.unlink(dest_path)
                if os.path.isdir(src):
                    shutil.copytree(src, dest_path)
                else:
                    os.makedirs(os.path.dirname(os.path.abspath(dest_path)) or ".", exist_ok=True)
                    shutil.copy2(src, dest_path)
            report["actions"].append({"op": "local_copy", "src": src, "dest": dest_path})

        if verify_against is not None:
            actual = self._manifest_for_path(dest_path)
            if actual.get("files") != (verify_against.get("files") or []):
                raise ValueError("persistent_restore_verify_mismatch")
            report["verified"] = True
            report["manifest"] = actual
        elif self.config.verify_on_sync and os.path.exists(dest_path):
            report["manifest"] = self._manifest_for_path(dest_path)
            report["verified"] = None
        report["ok"] = True
        report["dest_path"] = dest_path
        return report

    def rewrite_restored_dcp_pointers(self, root: str) -> list[dict[str, Any]]:
        """Point restored DCP pointers at their restored generation directories.

        DCP pointers store the publisher's absolute ``dcp_dir``. After copying a
        mirror to a new location that path no longer exists, so a restored
        pointer would be unusable. This only rewrites pointers whose target is
        missing and whose generation directory is present under ``root``.
        """
        rewritten = []
        for dirpath, _dirs, files in os.walk(root):
            for filename in files:
                if not filename.endswith(".dcp.json"):
                    continue
                pointer_path = os.path.join(dirpath, filename)
                try:
                    with open(pointer_path, "r", encoding="utf-8") as handle:
                        pointer = json.load(handle)
                except Exception:
                    continue
                if not isinstance(pointer, dict) or pointer.get("format") != "axyron-dcp-train-pointer-v1":
                    continue
                dcp_dir = pointer.get("dcp_dir")
                if not isinstance(dcp_dir, str) or os.path.isdir(dcp_dir):
                    continue
                generation = os.path.basename(os.path.normpath(dcp_dir))
                candidate = os.path.join(root, generation)
                if not os.path.isdir(candidate):
                    candidate = os.path.join(dirpath, generation)
                if not os.path.isdir(candidate):
                    continue
                updated = dict(pointer)
                updated["dcp_dir"] = os.path.abspath(candidate)
                tmp = pointer_path + ".rewrite-tmp"
                with open(tmp, "w", encoding="utf-8") as handle:
                    json.dump(updated, handle, indent=2)
                    handle.write("\n")
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(tmp, pointer_path)
                rewritten.append({"pointer": pointer_path, "dcp_dir": updated["dcp_dir"]})
        return rewritten

    def restore_latest_into(self, output_dir: str) -> dict[str, Any]:
        """Best-effort restore of mirrored local artifacts into output_dir (local backend)."""
        if self.config.backend == "local" and self.config.local_mirror_dir and os.path.isdir(self.config.local_mirror_dir):
            os.makedirs(output_dir, exist_ok=True)
            copied = []
            for name in os.listdir(self.config.local_mirror_dir):
                src = os.path.join(self.config.local_mirror_dir, name)
                dst = os.path.join(output_dir, name)
                if os.path.exists(dst):
                    continue
                if os.path.isdir(src):
                    shutil.copytree(src, dst)
                else:
                    shutil.copy2(src, dst)
                copied.append(name)
            rewritten = self.rewrite_restored_dcp_pointers(output_dir)
            return {"ok": True, "backend": "local", "copied": copied,
                    "rewritten_dcp_pointers": rewritten}
        return {"ok": False, "skipped": True, "reason": "restore_only_supported_for_local_mirror"}
