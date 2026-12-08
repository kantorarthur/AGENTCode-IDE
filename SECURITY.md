# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately on GitHub: open the repository's **Security** tab and choose **Report a vulnerability**
(https://github.com/kantorarthur/AGENTCode-IDE/security/advisories/new). Only the maintainer sees the report.

Include what you can of:

- what an attacker can do, and what they need first (a project they made you open, a network position, access to your account);
- the steps to reproduce it, or a small project that shows it;
- the AGENTCode version (Settings > About) and your operating system.

You will get an answer within a week. Once a fix is released, the advisory is published with credit to you, unless you prefer not to be named.

## Supported versions

Only the latest release gets security fixes. AGENTCode updates itself: Settings > About shows your version and checks for a newer one.

## What is in scope

AGENTCode runs AI agents, build tools and language servers on your computer, so these matter most:

- a project making AGENTCode run a command you did not see and trust (the commands in `.agentic_ide/config.json` must be approved first);
- an agent changing files outside its own git worktree, or outside the files and folders you gave it;
- API keys or ChatGPT sign-in tokens leaving the operating system's credential store, reaching a log file or being sent anywhere other than their provider;
- an update that is not signed with the project's key being installed;
- inline suggestions sending a file that git ignores, or one that looks like it holds secrets.

What an agent does inside its own worktree with the tools you allowed is the agent's behaviour, not a vulnerability in AGENTCode.
