import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

process.env.DATABASE_PATH = `/tmp/opencode/axyron-api-${randomUUID()}.sqlite`;
try { fs.unlinkSync(process.env.DATABASE_PATH); } catch {}

const { app } = await import("./app.ts");

test("health", async () => {
  const res = await app.request("/api/health");
  assert.equal(res.status, 200);
});

test("inference pending", async () => {
  const res = await app.request("/api/inference/status");
  const body = await res.json();
  assert.equal(body.integration, "pending");
});

test("register/login/me flow", async () => {
  const email = `u${Date.now()}@test.local`;
  let res = await app.request("/api/auth/register", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) });
  assert.equal(res.status, 201);
  res = await app.request("/api/auth/login", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ email, password: "password123" }) });
  assert.equal(res.status, 200);
  const { token } = await res.json();
  res = await app.request("/api/auth/me", { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
  const me = await res.json();
  assert.equal(me.user.email, email);
});

test("chat blocked when no credits and no simulated inference", async () => {
  const email = `c${Date.now()}@test.local`;
  await app.request("/api/auth/register", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) });
  const login = await (await app.request("/api/auth/login", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ email, password: "password123" }) })).json();
  const h = { authorization: `Bearer ${login.token}`, "content-type":"application/json" };
  const conv = await (await app.request("/api/chat/conversations", { method:"POST", headers: h, body: JSON.stringify({ title:"t" }) })).json();
  const res = await app.request(`/api/chat/conversations/${conv.conversation.id}/messages`, { method:"POST", headers: h, body: JSON.stringify({ content:"hola" }) });
  assert.equal(res.status, 402);
});

test("admin endpoint forbidden for normal user", async () => {
  const email = `a${Date.now()}@test.local`;
  await app.request("/api/auth/register", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) });
  const login = await (await app.request("/api/auth/login", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ email, password: "password123" }) })).json();
  const res = await app.request("/api/admin/summary", { headers: { authorization: `Bearer ${login.token}` } });
  assert.equal(res.status, 403);
});


test("user data separation conversations", async () => {
  const mk = async (n:string)=>{ const email=`s${n}${Date.now()}@test.local`; await app.request("/api/auth/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email,password:"password123",acceptTerms:true})}); return (await (await app.request("/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email,password:"password123"})})).json()).token; };
  const t1=await mk("1"), t2=await mk("2");
  const h1={authorization:`Bearer ${t1}`,"content-type":"application/json"};
  const h2={authorization:`Bearer ${t2}`};
  const conv=await (await app.request("/api/chat/conversations",{method:"POST",headers:h1,body:JSON.stringify({title:"p"})})).json();
  const res=await app.request(`/api/chat/conversations/${conv.conversation.id}/messages`,{headers:h2});
  assert.equal(res.status, 404);
});

test("openapi served", async () => {
  const res=await app.request("/api/openapi.json");
  assert.equal(res.status, 200);
  const b=await res.json();
  assert.equal(b.openapi,"3.1.0");
});
