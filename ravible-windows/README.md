# Ravible for Windows

Run `npm ci --ignore-scripts` to install the build tools, then run
`build.ps1` on Windows to generate `dist/Ravible-Windows-x64.zip`.
Extract the ZIP and open `Ravible.exe`. The app loads the Ravible app interface. Run `build.ps1 -Publish` before
packaging the Ravible server to put the Windows ZIP in its public downloads.
Use `-OutputDirectory` if the Electron staging files need a separate drive.

Run `build.ps1 -Local` for `dist/Ravible-Local-Windows-x64.zip`. Its
`Ravible-Local.exe` opens the development site at `http://localhost:3002`
and keeps its login separate from the live version.

The optional `playback-proxy.json` in Electron's Ravible user-data directory
accepts a CONNECT proxy and exact external media hostnames. Restart after
changing it.

```json
{
  "host": "127.0.0.1",
  "port": 10809,
  "mediaHosts": ["media.example.com"]
}
```

The Windows app looks for a matching full-length Audius track on the device.
If there is no match, it uses bundled yt-dlp and Deno to find YouTube audio.
Chromium requests the audio directly from the selected provider. To save a
track when the provider offers a download, use **Ravible → Download current
track** or **Ctrl+Shift+S**.

The optional proxy applies to Chromium requests for the listed hosts.
The local yt-dlp process uses its own network connection.
