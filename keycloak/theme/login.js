// The tokens of brand/theme.css apply under .js-tokens (as in the workspace); loaded in <head>, so before the first paint.
document.documentElement.classList.add("js-tokens");
// Link to the legal page below the login card. It is a page of the workspace: keycloak.<address> -> <address>/legal.
document.addEventListener("DOMContentLoaded", () => {
  // Browser tab: the sign of the lakehouse instead of Keycloak's own
  const icon = document.querySelector('link[rel~="icon"]');
  if (icon) { icon.type = "image/svg+xml"; icon.href = icon.href.replace("favicon.ico", "lakehouse-icon.svg"); }
  const { protocol, host, hostname } = location;
  const main = document.querySelector(".pf-v5-c-login__main");
  if (!main || !hostname.startsWith("keycloak.")) return;
  const link = document.createElement("a");
  link.href = `${protocol}//${host.slice(9)}/legal`;
  link.textContent = "Impressum & Datenschutz";
  link.className = "legal-link";
  main.after(link);
});
