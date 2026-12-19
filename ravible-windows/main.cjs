const { app, BrowserWindow, dialog, Menu, session } = require("electron");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { installLocalAudio } = require("./local-audio.cjs");

const local = process.argv.includes("--ravible-local") || require("./package.json").ravibleLocal === true;
const site = local ? "http://localhost:3002" : "https://calixam.ir";
if (local) app.setPath("userData", join(app.getPath("appData"), "Ravible-Local"));
const hostnamePattern = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

function isRavible(url) {
  return URL.canParse(url) && new URL(url).origin === site;
}

async function configureMediaProxy(browserSession) {
  const path = join(app.getPath("userData"), "playback-proxy.json");
  let config;
  try {
    config = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const { host, port, mediaHosts } = config;
  if (typeof host !== "string" || !hostnamePattern.test(host) ||
      !Number.isInteger(port) || port < 1 || port > 65535 ||
      !Array.isArray(mediaHosts) || mediaHosts.length === 0 ||
      mediaHosts.some(value => typeof value !== "string" || !hostnamePattern.test(value) ||
        /(^|\.)calixam\.ir$/i.test(value))) {
    throw new Error("Invalid playback proxy configuration.");
  }
  const hosts = mediaHosts.map(value => value.toLowerCase());
  const pac = `function FindProxyForURL(url, host) {
    var mediaHosts = ${JSON.stringify(hosts)};
    return mediaHosts.indexOf(host.toLowerCase()) >= 0
      ? ${JSON.stringify(`PROXY ${host}:${port}`)} : "DIRECT";
  }`;
  await browserSession.setProxy({
    mode: "pac_script",
    pacScript: "data:application/x-ns-proxy-autoconfig;base64," + Buffer.from(pac).toString("base64"),
  });
  const route = await browserSession.resolveProxy(`https://${hosts[0]}/`);
  const siteRoute = await browserSession.resolveProxy(site);
  if (route !== `PROXY ${host.toLowerCase()}:${port}` || siteRoute !== "DIRECT") {
    throw new Error("Chromium did not apply the configured playback proxy.");
  }
}

async function start() {
  const browserSession = session.fromPartition("persist:ravible");
  browserSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(permission === "media" && isRavible(details.requestingUrl) &&
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio");
  });
  browserSession.setPermissionCheckHandler((_contents, permission, origin, details) =>
    permission === "media" && isRavible(origin) && details.mediaType === "audio");

  await configureMediaProxy(browserSession);

  const window = new BrowserWindow({
    title: "Ravible",
    icon: join(__dirname, "ravible-icon.png"),
    width: 1200,
    height: 800,
    backgroundColor: "#07060D",
    autoHideMenuBar: true,
    webPreferences: {
      session: browserSession,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const eventName of ["will-navigate", "will-redirect"]) {
    window.webContents.on(eventName, (event, url) => {
      if (!isRavible(url)) event.preventDefault();
    });
  }
  const userAgent = `${window.webContents.getUserAgent()} RavibleApp/${app.getVersion()}`;
  window.webContents.setUserAgent(userAgent);
  const currentAudio = installLocalAudio(browserSession, window, site, userAgent);
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: "Ravible",
    submenu: [{
      label: "Download current track",
      accelerator: "Ctrl+Shift+S",
      click: () => {
        const audio = currentAudio();
        if (!audio) {
          void dialog.showMessageBox(window, { message: "Play a track before downloading it." });
          return;
        }
        if (!audio.downloadUrl) {
          void dialog.showMessageBox(window, { message: "This provider offers playback only for this track." });
          return;
        }
        window.webContents.downloadURL(audio.downloadUrl, { headers: audio.headers });
      },
    }, { role: "quit" }],
  }]));
  browserSession.on("will-download", (_event, item) => {
    const audio = currentAudio();
    if (audio?.downloadUrl && item.getURLChain().includes(audio.downloadUrl)) {
      const filename = audio.downloadUrl === audio.url ? audio.filename : item.getFilename();
      item.setSaveDialogOptions({ defaultPath: join(app.getPath("downloads"), filename) });
    }
  });
  await window.loadURL(site);
}

app.on("window-all-closed", () => app.quit());
app.whenReady().then(start).catch(error => {
  dialog.showErrorBox("Ravible", error.message);
  app.quit();
});
