# Gemini Media für Claude

Lokaler MCP-Server, mit dem Claude über deinen eigenen Gemini-API-Schlüssel Bilder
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
- Wird Claude während einer Generierung beendet, geht das Ergebnis verloren, kann aber trotzdem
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
