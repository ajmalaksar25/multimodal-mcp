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

- **Files.** [Which files the tools can reach](README.md#which-files-the-tools-can-reach)
  says what they may read and write. Files are checked for their format, not for
  what they show: a private photo can be sent unless you limit the folders.
- **Links and other programs.** The folder limit is not a sandbox. A program that
  swaps folders for links during the check may get past it. Without a limit, a
  link on your disk that points to a network share is followed.
- **Spend.** `DAILY_BUDGET_USD` works on estimates, so set a limit at the provider
  too. See [Usage analytics](README.md#usage-analytics).
- **Stored keys.** Without a passphrase they are safe from leaks by commit or sync,
  not from someone who can read your home folder. See
  [Credentials](README.md#credentials).
