# Galley

Review a LaTeX paper with several AI models. Select text, comment, compare answers, and accept, edit or reject each suggestion. Galley runs on your own computer, and your `.tex` files stay plain LaTeX on disk.

## Start

```bash
git clone https://github.com/afloresep/galley.git
cd galley
npm install
node bin/galley.mjs
```

This opens your list of papers at http://localhost:4310. Choose a draft from disk or upload a zip, then choose the results folder: what the models may read to check numbers, such as the repository behind the paper.

You can also open a draft directly:

```bash
node bin/galley.mjs path/to/paper --context path/to/project
```

The draft can be a folder, a `.tex` file or a `.zip`. A zip is unpacked into a folder beside it, and the zip itself never changes. To try it, open `example`; one number in it does not match its results file. Run `npm link` once if you want a `galley` command.

You need:

- Node 24 and git.
- A TeX installation with `pdflatex`, `bibtex` and `synctex` for the PDF. On macOS, MacTeX.
- `pdftocairo` to show PDF figures in the text. On macOS, `brew install poppler`.
- At least one of `claude`, `codex` or `agy` (Gemini), installed and signed in.

## Without internet

Everything except the models works offline: reading, editing, comments, history and the PDF. Comments you send are saved and marked as waiting. Galley checks every 15 seconds and sends them when the connection is back, also if you closed it in between. They are asked about the text as it is then.

Before you travel, start Galley once while online so it knows your models, and open the paper once with the PDF so TeX has what it needs.

Comments, rules and history live in `.galley` inside the paper's folder. Copy the whole folder to move them to another computer. Copies do not sync with each other.

## With a collaborator

They do not need Galley. In **Share**, choose **Review copy to send** and send them the HTML file. They open it in a browser, select text, write comments and press **Save comments**, which gives them a small file to send back. Import it from the same menu, or drop it on the page. Their comments appear in the sidebar with their name, each on its passage, also if you have edited the paper since. No model sees them until you ask one.

The review copy holds the whole paper, its figures and its LaTeX source, without the `%` comments in the source and without your own comments.

## Editing

Clicking and selecting never show LaTeX. To change a formula, citation or command, select it and press **Edit LaTeX**. `Esc` or clicking elsewhere hides it again. Galley writes `%`, `&`, `#` and `_` as LaTeX needs them when you type them in the text.

`A` accept, `E` edit, `R` reject, `L` later, `J` `K` next and previous, arrows to change model. They work when the cursor is not in the text. `Ctrl Enter` sends, `Ctrl S` saves a named version, `Ctrl F` searches. On macOS, use `⌘`.

## Models

Galley runs the command-line apps you are already signed in to. It removes API keys from their environment, so use counts against your plans.

Models cannot change your files. Codex runs in its read-only sandbox, and Claude gets only its reading tools. Gemini's app writes files even in plan mode, so it runs in a read-only sandbox: `bwrap` on Linux, `sandbox-exec` on macOS. The macOS one has not been tested yet.

What you select, the text around it and any file a model opens go to that model's provider.

## Where things are

- `.galley/` beside the paper: comments, writing rules and version history (a private git repository). It ignores itself in your own git.
- `~/.config/galley/`: your list of papers and models. `~/.cache/galley/`: compiled PDFs and figure previews. `~/Galley/`: zips you upload.
- `shared/latex.ts` turns source into what you read. `server/agents.ts` holds the three model adapters, and `server/models.ts` the waiting line.

## Licence

[MIT](LICENSE) for the code. The text font is Latin Modern (GUST Font License). Provider logos come from Simple Icons and belong to their owners.
