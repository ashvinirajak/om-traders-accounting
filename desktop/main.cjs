const { app, BrowserWindow, shell, session } = require("electron");
const path = require("node:path");

const APP_URL = process.env.LEKHANOVA_URL || "https://ashvinirajak.github.io/om-traders-accounting/";
const TRUSTED_ORIGIN = new URL(APP_URL).origin;

function isTrustedUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === TRUSTED_ORIGIN && (url.protocol === "https:" || url.protocol === "http:");
  } catch {
    return false;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#0b1730",
    title: "LekhaNova | OM Traders Desktop ERP",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  win.once("ready-to-show", () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isTrustedUrl(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  win.loadURL(APP_URL);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
