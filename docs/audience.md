# Who needs this most

We don't know yet. This page holds the guesses, what supports them, and the small tests that decide. Numbers were read on 1 January 2027.

## What we found

| Who | Why they might need it | Sign of demand | Against it |
|---|---|---|---|
| Game makers using coding agents | A bug in motion doesn't show in a screenshot | A user calls the missing video check ["kind of a deal breaker"](https://github.com/anthropics/claude-code/issues/12676#issuecomment-6386062032) for game development. [unity-mcp](https://github.com/CoplayDev/unity-mcp) has 17,000 stars, [godot-mcp](https://github.com/Coding-Solo/godot-mcp) 7,500 | One voice so far. Our own test passed: [20 of 20 added bugs found](../evals/README.md#game-bugs-1-january-2027), but those were added by us |
| People building apps who don't read code | A recording is the easiest bug report they can make | [claude-code#80865](https://github.com/anthropics/claude-code/issues/80865) says this; [#12676](https://github.com/anthropics/claude-code/issues/12676) has 58 reactions | [claude-video](https://github.com/bradautomates/claude-video) has 24,800 stars and covers most of it |
| People making videos with agents | The agent can check the video it just made | [video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft) has 30,000 stars, [ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) 19,900 | Both already check their own output. Nobody was found asking for more |
| Audio professionals | Judging a mix or a dub | [claude-code#118281](https://github.com/anthropics/claude-code/issues/118281), 4 reactions | Small, and we only tested speech |
| Meeting notes, YouTube transcripts | Turn recordings into text | Many users | Crowded, with free local tools of up to 5,700 stars. Skip |

Two things hold for every group:

- **For watching video, the popular tools are plugins.** The two leading ones for Claude Code have 24,800 and 1,700 stars. The top result for "mcp video understanding" has 46. Easy installation may be one reason, so this project is a plugin too now.
- **Our difference is fast events.** claude-video stops at 2 frames per second, and [its users noticed](https://github.com/bradautomates/claude-video/issues/37). We go to 24.

## The first test

One [guide for game makers](guides/game-bugs.md) and one [for people building apps](guides/screen-recording-bugs.md). Same length, same effort, each backed by recordings we tested, each shared once where those people already talk.

- **Number that decides:** unique visitors to each guide in 14 days, from GitHub's traffic page.
- **Starts:** the day both are shared. **Ends:** 14 days later, because GitHub keeps only 14 days.
- **A guide wins** with at least 25 visitors and twice the other one. Then that group leads the README, and we build what they ask for next.
- **If neither reaches 25,** the groups or the places were wrong. Try video makers next, and don't polish the losing guides.
- **Also noted:** stars (0 at the start) and people who cloned the repository (3 in the last 14 days, probably our own machines and CI). Installing the plugin clones it.
- **Not used:** npm downloads. Most are robots: 647 came on one day, the day of a release.

Where to share them, checked on 1 January 2027:

- **Possible, rules not confirmed:** r/aigamedev and r/vibecoding. Reddit's rule pages can't be read by our tools, and other sites disagree about them. Read the sidebar first, and ask the moderators if it isn't clear.
- **Ruled out:** Show HN, because its [guidelines](https://news.ycombinator.com/showhn.html) exclude reading material such as guides.
- **The account matters:** a first post from a new account that links to your own project looks like spam and may be hidden. The 14 days start only when both posts are visible to someone who isn't signed in.

## Rules

- Every claim in a guide comes from a recording we ran.
- No pages made only for search engines, and no posts in places that don't allow them.
- No promotion in other companies' or projects' issue trackers. This tool mostly uses Gemini, so least of all in those of Google's competitors.
- Posts go out under the owner's name only after the owner has read them.
