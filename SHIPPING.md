# Shipping Tag Atlas

Maintainer notes. This file is not part of the installed plugin: a published archive holds only the program, `plugin.toml`, `README.md` and `LICENSE`.

Tag Atlas is a contract-2 plugin with one nav page and a single grant (`read`). There are two ways to get it to people.

## 1. Through the Monbooru registry (recommended)

The [registry](https://github.com/monbooru/registry) lists community plugins as one JSON file each under `plugins/`. For a Go plugin it builds the program itself from a commit on your repository's default branch (Linux and Windows, amd64 and arm64), publishes the archives as registry release assets, and monloader installs the result in one click from its Registry page.

### Before you push

1. `go vet ./...` and `go test ./...` pass.
2. The program builds the way the registry builds it — pure Go, no C compiler, static on Linux:

   ```sh
   CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags nodynamic -o /tmp/tag-atlas .
   ```

   `GOOS=windows GOARCH=amd64` (and the `arm64` pair) should build from the same sources.
3. `monbooru plugin check <folder>` reports no problems. It prints what Monbooru will ask the user to approve (the description, the `read` grant, the "Tag Atlas" page in the top menu and the command). On Windows it also writes `plugin-check.txt` into the folder; delete that file before committing (it is in `.gitignore`).
4. `plugin.toml` has the release's `version` (bump it for every release) and `go.mod`'s `go` line is not newer than monbooru's own (monbooru 2.0.0 says `go 1.27.5`; this plugin says `go 1.25.0`).
5. Nothing private is committed: no tokens, no local paths, no build output (`tag-atlas`, `tag-atlas.exe`, `plugin-check.txt` are ignored).
6. The repository root is this folder, with `go.mod`, `main.go`, `plugin.toml`, `README.md` and `LICENSE` at the top. The repo may be named anything (for example `monbooru-tag-atlas`); the plugin's name, and the folder Monbooru installs it into, is `tag-atlas`, which matches `command = "./tag-atlas"` and `command_windows = "./tag-atlas.exe"` in `plugin.toml`.

### 1. Push the repository

The repository is <https://github.com/sr-patel/monbooru-tag-atlas> (public, default branch `main`). Push this folder to it and note the full commit hash to build:

```sh
git init -b main
git add .
git commit -m "Tag Atlas 1.0.0"
git remote add origin https://github.com/sr-patel/monbooru-tag-atlas.git   # already added in this checkout
git push -u origin main
git rev-parse HEAD
```

### 2. Add the registry entry

Fork [monbooru/registry](https://github.com/monbooru/registry) and add `plugins/tag-atlas.json` — the file name is the plugin's name. Keep the field order and the two-space indent (this is `tag-cloud.json`'s shape):

```json
{
  "format": 2,
  "description": "An interactive atlas of how tags co-occur across your library",
  "by": "sr-patel",
  "source": "https://github.com/sr-patel/monbooru-tag-atlas",
  "language": "go",
  "contract": 2,
  "monbooru": "v2.0.0",
  "asks": {
    "grants": [
      "read"
    ],
    "models": [],
    "events": []
  },
  "adds": [
    "Tag Atlas"
  ],
  "repo": "https://github.com/sr-patel/monbooru-tag-atlas",
  "path": ".",
  "commit": "<full hash of the commit on the default branch>"
}
```

- `asks` and `adds` repeat `plugin.toml`: the `read` grant, no models, no events, and the slot label "Tag Atlas". The registry's online check compares them.
- `commit` must be the full 40-character hash of a commit on the default branch of `repo`. The registry builds exactly that commit; do not amend or force-push it afterwards.
- `path` is the folder with the `main` package and its own `go.mod`: `"."` because this repository's root is the plugin.
- Leave `assets` out; the registry adds it after the build.

### 3. Check the entry, then open the pull request

From a checkout of [monloader](https://github.com/monbooru/monloader):

```sh
go run ./cmd/registry-check path/to/registry                 # offline checks
go run ./cmd/registry-check -online path/to/registry         # also compares asks/adds and the commit via GitHub
go run ./cmd/registry-check -fix path/to/registry            # rewrites formatting and field order
```

Open one pull request to monbooru/registry containing only `plugins/tag-atlas.json`. After a moderator merges it, the registry builds the archives, adds the `assets` block and signs them; monloader's Registry page then lists Tag Atlas and installs it in one click.

### 4. Releasing an update

Push the change, bump `version` in `plugin.toml`, then send a registry pull request that updates `commit` in `plugins/tag-atlas.json` to the new full hash. A version that only fixes or improves the existing page, or changes options, applies without a new approval; a version that asks for another grant, a model, an event, or adds its first page/panel/button of a new kind needs the user's approval again. The plugin already asks for `read` and adds the "Tag Atlas" nav page, so ordinary updates need no re-approval.

## 2. By hand (no registry)

Build the program for the platform you are handing it to and package it the way Monbooru expects:

```sh
GOOS=windows GOARCH=amd64 go build -o tag-atlas.exe .   # Windows
GOOS=linux   GOARCH=amd64 go build -o tag-atlas .       # Linux
```

Zip the folder as `tag-atlas/` containing only `tag-atlas.exe` (or `tag-atlas`), `plugin.toml`, `README.md` and `LICENSE`. To install, unzip it into `<monbooru>/plugins/` next to `monbooru.toml`, then enable **Tag Atlas** under **Settings → Plugins**. The page, CSS and JavaScript are already inside the program, so nothing else is needed.

## Release checklist

- [ ] `go vet ./...`, `go test ./...`, `gofmt -l .` clean
- [ ] Linux static build (`CGO_ENABLED=0 ... -tags nodynamic`) and Windows build succeed
- [ ] `monbooru plugin check <folder>` clean; `plugin-check.txt` deleted
- [ ] `version` in `plugin.toml` bumped; README still matches the UI
- [ ] Changes committed and pushed to the default branch; note the full hash
- [ ] Registry entry `plugins/tag-atlas.json` updated with the new `commit`; `registry-check` (with `-online`) clean
- [ ] One pull request, one file
