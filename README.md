# Gemini Media für Claude, Codex, Antigravity, Hermes und OpenCode

Lokaler MCP-Server, mit dem dein KI-Programm über deinen eigenen Gemini-API-Schlüssel Bilder
(Nano Banana 3) und Videos (Gemini Omni 1.2 Flash) erzeugt. Läuft unter Windows und Linux.

## Voraussetzung

Ein API-Schlüssel aus [Google AI Studio](https://aistudio.google.com/apikey) mit aktivierter
Abrechnung. Beide Modelle haben kein kostenloses Kontingent.

## Installation in Claude Desktop (Windows und Linux)

1. [`gemini-media.mcpb`](gemini-media.mcpb) aus diesem Repository herunterladen.
2. In Claude Desktop: **Einstellungen → Erweiterungen → Erweiterte Einstellungen → Erweiterung installieren**
   und die Datei auswählen.
3. API-Schlüssel eintragen, bei Bedarf den Speicherordner ändern, Erweiterung aktivieren.

## Installation in Claude Code

Benötigt Node.js ab Version 20. `gemini-media.mcpb` ist ein ZIP-Archiv: entpacken und den Pfad
zu `server/index.cjs` einsetzen.

```bash
claude mcp add gemini-media --scope user --env GEMINI_API_KEY=DEIN_SCHLUESSEL -- node /pfad/zu/server/index.cjs
```

Der Schlüssel steht danach im Klartext in der Konfiguration von Claude Code.

## Installation in Codex, Antigravity, Hermes und OpenCode

Benötigt [Node.js](https://nodejs.org) ab Version 20. Funktioniert unter Windows und Linux gleich.

1. Dieses Repository herunterladen (**Code → Download ZIP**) und entpacken, oder klonen.
2. Im Ordner des Repositorys ein Terminal öffnen und den Installer für dein Programm starten:

```bash
node dist/install.cjs codex
```

```bash
node dist/install.cjs antigravity
```

```bash
node dist/install.cjs hermes
```

```bash
node dist/install.cjs opencode
```

Mehrere Namen auf einmal gehen auch, `all` richtet alle vier ein.

3. Beim ersten Mal den Gemini-Schlüssel eingeben (die Eingabe bleibt unsichtbar) und das Programm neu starten.

Der Installer ergänzt nur den Eintrag `gemini-media` und lässt andere Einstellungen stehen. Vor der ersten
Änderung legt er eine Sicherung mit der Endung `.vor-gemini-media` an.

| Programm | Geänderte Datei | Prüfen |
| --- | --- | --- |
| Codex | `~/.codex/config.toml` | `codex mcp list` |
| Antigravity | `~/.gemini/config/mcp_config.json` | MCP-Servers-Ansicht in den Einstellungen |
| Hermes | `~/.hermes/config.yaml`, Windows: `%LOCALAPPDATA%\hermes\config.yaml` | `hermes mcp test gemini-media` |
| OpenCode | `~/.config/opencode/opencode.json` oder `.jsonc` | `opencode mcp list` |

`~` ist dein Benutzerordner, unter Windows `%USERPROFILE%`. Server und Schlüssel liegen einmalig in
`~/.gemini-media`. Der Schlüssel steht dort im Klartext in `config.json`, unter Linux nur für dich lesbar.
Dort lassen sich auch die unten genannten Umgebungsvariablen eintragen.

- **Schlüssel ändern:** `--key` anhängen
- **Entfernen:** `--uninstall` anhängen
- **Aktualisieren, oder nachdem Node.js an einen anderen Ort installiert wurde:** Installer erneut starten
- **Ältere Antigravity-Versionen** lesen `~/.gemini/antigravity/mcp_config.json`. Dann den Eintrag dorthin kopieren.

## Benutzung

Einfach im Chat schreiben, zum Beispiel:

- „Erzeuge ein Bild: Leuchtturm im Sturm, 16:9“
- „Mach den Himmel violett“ (bearbeitet das letzte Ergebnis)
- „Skaliere das Bild auf 4K hoch“
- „Animiere das Bild als 5-Sekunden-Video in 360p“
- „Verlängere das Video um 5 Sekunden“

| Werkzeug | Zweck |
| --- | --- |
| `generate_image` | Bild erzeugen, bearbeiten, bis zu 14 Referenzbilder, transparenter Hintergrund, 1K bis 8K |
| `upscale_image` | Bild auf 2K, 4K oder 8K hochskalieren |
| `generate_video` | Video mit Ton, 3 bis 15 s, 360p bis 4k, aus Text oder Bildern; bearbeiten und verlängern |
| `check_job` | Ergebnis einer länger laufenden Generierung abholen |

Dateien landen in `GeminiMedia` im Benutzerordner. Vorhandene Dateien werden nie überschrieben.

## Kosten

Ungefähre Preise, Stand Dezember 2026. Maßgeblich ist [Googles Preisliste](https://ai.google.dev/gemini-api/docs/pricing).

| | |
| --- | --- |
| Bild 1K / 2K / 4K / 8K | 0,03 / 0,05 / 0,11 / 0,34 USD |
| Video 720p | ca. 0,07 USD pro Sekunde |

## Grenzen

- Eigene (hochgeladene) Videos lassen sich im EWR, in der Schweiz und in Großbritannien laut Google
  nicht bearbeiten oder verlängern. Mit Gemini erzeugte Videos schon.
- Wird das Programm während einer Generierung beendet, geht das Ergebnis verloren, kann aber trotzdem
  berechnet werden.
- claude.ai im Browser und die Mobil-App können lokale MCP-Server nicht nutzen.
- Referenzdateien werden zu Google hochgeladen. Der Server akzeptiert nur echte Bild- und Videodateien.

## Umgebungsvariablen

`GEMINI_API_KEY`, `GEMINI_OUTPUT_DIR`, `GEMINI_IMAGE_MODEL`, `GEMINI_VIDEO_MODEL`,
`GEMINI_WAIT_SECONDS` (Wartezeit pro Aufruf, Standard 45)

## Entwicklung

```bash
npm install
```

```bash
npm test
```

```bash
npm run pack
```
