# Despliegue del frontend (web + APK) — Axyron Atomic

Subdominios propuestos (tú los creas en tu DNS):
- `app.axyronatomic.com`: web de usuarios y admin (archivos estáticos).
- `api.axyronatomic.com`: API (`apps/api`, puerto 8787).

## 1. DNS
Registros A de `app` y `api` hacia la IP de tu servidor. Comprueba con `dig +short app.axyronatomic.com`.

## 2. Compilar la web
```
cd apps/web            # aquí va el contenido de web-v2
npm install
npm run build          # usa .env.production (VITE_API_BASE=https://api.axyronatomic.com)
sudo mkdir -p /var/www/axyron-web && sudo cp -r dist/* /var/www/axyron-web/
```

## 3. Nginx (añade, no toques los sitios existentes ni el puerto 8080 del VPN)
```
server {
  server_name app.axyronatomic.com;
  root /var/www/axyron-web;
  location / { try_files $uri /index.html; }
}
server {
  server_name api.axyronatomic.com;
  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header CF-Connecting-IP "";   # evita que un cliente falsifique su IP
  }
}
```
Luego: `sudo nginx -t && sudo systemctl reload nginx` y
`sudo certbot --nginx -d app.axyronatomic.com -d api.axyronatomic.com`.

## 4. Variables de la API
`APP_ENV=production` y `CORS_ORIGIN=https://app.axyronatomic.com` (la API acepta un solo origen; la APK usa ese mismo origen gracias a `capacitor.config.ts`).
Obligatorias para que la API funcione en producción (según `rate-limit.ts`):
- `TRUST_PROXY_HEADERS=true`: sin esto, en producción **todas** las rutas `/api/*` (incluida `/api/health` y el login) responden 503 `rate_limit_client_identity_unavailable`.
- PostgreSQL activo: con SQLite en producción el limitador responde 503 `rate_limit_store_unavailable`.
- La API debe escuchar solo en `127.0.0.1:8787` (no expuesta a internet). Si no, un cliente podría saltarse nginx y falsificar `X-Real-IP` o `X-Forwarded-For`.
- El nginx de arriba sobrescribe `X-Real-IP` y `X-Forwarded-For` y vacía `CF-Connecting-IP`, porque la API los lee en ese orden: `cf-connecting-ip`, `x-real-ip`, `x-forwarded-for`. Si más adelante pones Cloudflare delante, cambia esta configuración.

## 5. APK (Android)
Requiere Node, JDK 17 y Android SDK (Android Studio).
```
npm install @capacitor/core @capacitor/android
npm install -D @capacitor/cli
npm run build
npx cap add android
npx cap sync android
cd android && ./gradlew assembleDebug     # APK de prueba en app/build/outputs/apk/debug/
```
Para publicar: crea un keystore (`keytool -genkey -v -keystore axyron.jks -alias axyron -keyalg RSA -keysize 2048 -validity 10000`), configura la firma en Android Studio y genera el release firmado. Guarda el keystore fuera del repo.

## Pendiente (no verificado)
Nada de esto se ha probado contra el servidor real. La inferencia, QvaPay, PostgreSQL y el correo siguen necesitando tus credenciales y autorización.
