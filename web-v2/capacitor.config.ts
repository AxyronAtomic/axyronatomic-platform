// Empaquetado Android (APK). El hostname coincide con el origen web permitido en CORS_ORIGIN.
const config = {
  appId: "com.axyronatomic.app",
  appName: "Axyron Atomic",
  webDir: "dist",
  server: { hostname: "app.axyronatomic.com", androidScheme: "https" },
};
export default config;
