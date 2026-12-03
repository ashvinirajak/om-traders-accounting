(() => {
  const button = document.getElementById("installAppButton");
  let promptEvent = null;
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./service-worker.js", {scope:"./"}).catch(error => console.warn("LekhaNova offline shell registration failed:", error)));
  }
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault(); promptEvent = event; if (button) button.hidden = false;
  });
  button?.addEventListener("click", async () => {
    if (!promptEvent) return;
    button.disabled = true; promptEvent.prompt(); await promptEvent.userChoice;
    promptEvent = null; button.hidden = true; button.disabled = false;
  });
  window.addEventListener("appinstalled", () => { if (button) button.hidden = true; promptEvent = null; });
})();
