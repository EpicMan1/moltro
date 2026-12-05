# Moltro

A terminal coding agent for **local AI models**: think "Claude Code, but for the models running on your own computer". Plus **moltromedia**, a terminal studio for making images, speech, sound effects, music, video and 3D.

No cloud, no API bill, no npm dependencies. Plain Node.js.

## Moltro, the coding agent

Run `moltro` in any project folder and chat with a local model that can work on your code. It talks to **Ollama** or **LM Studio** (and starts them if they aren't running).

![Moltro adding a --fahrenheit flag to a small project: it reads the file, edits it, checks it, and explains the change](screenshots/moltro.png)

**What the model can do**
- Read, write and edit files, search the project, run shell commands
- Browse the web, screenshot pages, and play-test web apps like a person (clicks, keys, typing)
- Make media with your local generators, use MCP apps, and send out helper agents
- Do math with a real calculator, never in its head: exact big numbers and fractions, equations, calculus, matrices, statistics

**What keeps small models on track**
- Broken tool calls are repaired, and edits that almost match still land
- Every changed file is syntax-checked; an edit that breaks a file is rolled back
- Before it says "done", your tests and its plan are checked
- Optional reviewer: a second model reviews each change before it's accepted

**In the app**
- `shift+tab`: modes (Read-only, Ask first, Edit freely, Full access)
- `/effort`: off (no reasoning), low (fast), medium, high (careful)
- `/memory`: what Moltro remembers about you from chat to chat (`open` to edit, `clear` to empty)
- `/model`: switch models
- `/rewind`: undo back to an earlier message, code included
- `/sessions`: saved chats
- `/stats`: speed and usage
- `@skill`: run a skill. Ten are built in (review, fix, test, polish, commit…), and you can write your own as markdown.

The mascot is **Phyelles**, a little animated folder:

<img src="sprites.png" alt="Phyelles' idle, thinking, done, error and stopped animations" width="600">

## moltromedia, the media studio

Run `moltromedia` for a full-screen studio with six tools: **Image, Speech, Sound effects, Music, Video, 3D**.

![moltromedia making a picture: a local LLM turns "a cozy cabin in a snowy forest at dusk" into a full prompt, then the image appears in the feed](screenshots/moltromedia.png)

- Describe what you want and press ⏎. Results show up in a feed with Play, Open and Show in Finder buttons.
- **AI prompt** mode has a local LLM turn a short idea into a full prompt (and write song lyrics). **Force prompt** sends exactly what you typed.
- Settings sit right under the header. `tab` moves through them, `/` lists every command.

> moltromedia needs a "Studio" server at `127.0.0.1:4500` that runs the generators (ComfyUI, Chatterbox, ACE-Step, LTX, TRELLIS…). That server is part of my own setup and isn't in this repo, so treat moltromedia as a reference unless you build a compatible one.

## Install

You need macOS, Node 20+, and Ollama or LM Studio with a model downloaded. Chrome (or Brave or Edge) is needed for play-testing.

```bash
git clone https://github.com/EpicMan1/moltro.git
cd moltro/moltro
npm link        # adds the `moltro` and `moltromedia` commands
moltro          # run it inside any project folder
```

Self-test: `node check.js`. Settings and chats live in `~/.moltro/`.

## What's in here

| Path | What it is |
|---|---|
| `moltro/bin/moltro.js` | The coding agent's terminal UI |
| `moltro/agent.js` | The brain: providers, tools, the agent loop, checks |
| `moltro/math.js` | The calc tool's math engine (no eval: it parses the math itself) |
| `moltro/bin/moltromedia.js`, `moltro/media.js` | The media studio |
| `moltro/skills/` | The built-in skills |
| `moltro/general knowledge and purpose.txt` | The full technical guide: read this to change the code |
| `screenshots/` | The screenshots above |
| `cli.html`, `sprites.html`, `sprites.png`, `folder.js` | Early design concepts and the sprite sheet |

## License

MIT: anyone can use it.
