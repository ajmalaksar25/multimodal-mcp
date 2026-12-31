# Security policy

## Reporting a problem

Please report it privately: open the repository's **Security** tab and choose
**Report a vulnerability**
([direct link](https://github.com/ajmalaksar25/multimodal-mcp/security/advisories/new)).
Don't open a public issue. Include the version, your operating system and the
steps that show the problem.

Fixes go into the newest version on npm. Older versions don't get them.

## What the server protects, and what it doesn't

The server runs on your computer with your rights. It treats the arguments of a
tool call as untrusted, because an agent can be talked into them by the content
it reads. Your settings and the files in its own folder are trusted.

- **Files that are sent.** The analyze tools and `input_images` send a local file
  only if it is a regular file whose first bytes are those of a supported image,
  audio or video format. This is a check of the format, not of what a picture or
  recording shows: any such file your user can read can be sent, unless you limit
  the folders with `MULTIMODAL_MCP_ALLOWED_DIRS`.
- **Files that are written.** Generated files get a new name in `output_dir`, and
  never replace a file. `MULTIMODAL_MCP_ALLOWED_DIRS` limits that folder too.
- **Network shares.** On Windows a path such as `\\host\share` is refused unless
  it is in an allowed folder. A link on your disk that points to a share is
  still followed.
- **Other programs.** The folder check is not a sandbox. A program that swaps
  folders for links while a call is checked may get past it.
- **Spend.** `DAILY_BUDGET_USD` works on estimates at list prices, and a call that
  starts under the budget can end above it. A failed call counts at its estimate
  if the provider may have billed it. Set a limit at the provider as well.
- **Stored keys.** Without a passphrase they are safe from leaks by commit or sync,
  not from someone who can read your home folder. See
  [Credentials](README.md#credentials).
