# Galley

Review a LaTeX paper with several AI models. Select text, comment, compare answers, and accept, edit or reject each suggestion. Galley runs on your own computer, and your `.tex` files stay plain LaTeX on disk.

## Start

```bash
git clone https://github.com/afloresep/galley.git
cd galley
npm install
node bin/galley.mjs
```

This opens http://localhost:4310. Drop your paper on the page:

- **LaTeX**: the `.zip` or `.tar.gz` you send to arXiv or download from Overleaf, or a `.tex` file. It is used exactly as it is.
- **Word, Markdown, OpenDocument and similar**: converted to LaTeX on your computer with pandoc, which comes with Galley.
- **PDF**: rebuilt as LaTeX. Without a model it takes seconds and works offline, but equations and tables stay as images. With a model they become LaTeX you can edit. Pages where the model changed much of the text fall back to the version without a model, and numbers that are not in the PDF are listed for you to check. Small wording changes are possible. If you have the source, use that instead.

**Browse this computer** opens a LaTeX folder where it is, without copying it, and lets you choose a results folder: what the models may read to check numbers, such as the repository behind the paper.

You can also open a draft directly:

```bash
node bin/galley.mjs path/to/paper --context path/to/project
```

The draft can be a folder, a `.tex` file or a `.zip`. A zip is unpacked into a folder beside it, and the zip itself never changes. To try it, open `example`; one number in it does not match its results file. Run `npm link` once if you want a `galley` command.

You need:

- Node 24 and git.
- A TeX installation with `pdflatex`, `bibtex` and `synctex` for the PDF. On macOS, MacTeX.
- `pdftocairo` to show PDF figures in the text and to take the figures out of a PDF you hand in. On macOS, `brew install poppler`.
- At least one of `claude`, `codex` or `agy` (Gemini), installed and signed in.

## Comments and chat

Select text and press **Comment**. Each comment is a thread of its own: send several, keep reading, and open any of them in the sidebar to see the answer and its suggestion or to reply. A dot marks answers you have not read. Up to five questions per provider run at the same time.

**Chat** is for questions about the whole paper, and the model gets all of it. You can keep several chats. If an answer suggests changes, accept them there or press **Show in text** to turn one into a comment on its passage.

## Without internet

Everything except the models works offline: reading, editing, comments, history and the PDF. Comments you send are saved and marked as waiting. Galley checks every 15 seconds and sends them when the connection is back, also if you closed it in between. They are asked about the text as it is then.

Before you travel, start Galley once while online so it knows your models, and open the paper once with the PDF so TeX has what it needs.

Comments, rules and history live in `.galley` inside the paper's folder. Copy the whole folder to move them to another computer. Copies do not sync with each other.

## With a collaborator

They do not need Galley. In **Share**, choose **Review copy to send** and send them the HTML file. They open it in a browser, select text, write comments and press **Save comments**, which gives them a small file to send back. Import it from the same menu, or drop it on the page. Their comments appear in the sidebar with their name, each on its passage, also if you have edited the paper since. No model sees them until you ask one.

The review copy holds the whole paper, its figures and its LaTeX source, without the `%` comments in the source and without your own comments.

## Editing

Clicking and selecting never show LaTeX. To change a formula, citation or command, select it and press **Edit LaTeX**. `Esc` or clicking elsewhere hides it again. Galley writes `%`, `&`, `#` and `_` as LaTeX needs them when you type them in the text.

`A` accept, `E` edit, `R` reject, `L` later, `J` `K` next and previous, arrows to change model. They work when the cursor is not in the text. `Esc` goes back to the list. `Enter` sends and `Shift Enter` starts a new line. `Ctrl Alt M` comments on the selection, `Ctrl S` saves a named version, `Ctrl F` searches. On macOS, use `⌘`.

## Models

Galley runs the command-line apps you are already signed in to. It removes API keys from their environment, so use counts against your plans.

For your comments and chats, models work as they do in their own apps: they follow your instructions files (such as `CLAUDE.md` or `AGENTS.md`), read the project, search the web, run commands to check a number, and remember what they did earlier in the same thread. The web searches and pages behind an answer are listed under it.

The difference is that the disk is read-only for them, so your paper changes only when you accept a suggestion. Codex uses its own sandbox. Claude and Gemini run inside `bwrap` on Linux or `sandbox-exec` on macOS, which has not been tested yet. Without `bwrap`, Claude cannot run commands and Gemini is not offered. Gemini gets only commands that read. Of Claude's connectors, only PubMed and bioRxiv are available, so it cannot send mail or messages.

The whole paper, and any file a model opens, go to that model's provider. Models are told not to put unpublished text or results in a web search, but nothing enforces it.

## Where things are

- `.galley/` beside the paper: comments, writing rules and version history (a private git repository). It ignores itself in your own git.
- `~/.config/galley/`: your list of papers and models. `~/.cache/galley/`: compiled PDFs and figure previews. `~/Galley/`: papers you hand in (set `GALLEY_DIR` to change it).
- `shared/latex.ts` turns source into what you read. `server/agents.ts` holds the three model adapters, and `server/models.ts` the waiting line.

## Licence

[MIT](LICENSE) for the code. The fonts are Latin Modern (GUST Font License) and Inter (SIL Open Font License), and the icons are Lucide (ISC). Word and Markdown files are read by [pandoc](https://pandoc.org) through the `pandoc-wasm` package, which npm installs and which is under the GPL. Provider logos come from Simple Icons and belong to their owners.
