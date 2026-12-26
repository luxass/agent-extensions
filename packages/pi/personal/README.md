# @luxass/pi-personal

Collects [Pi](https://pi.dev) extensions that are tuned to a single personal workflow rather than general enough to ship on their own.

## Install

```sh
pi install npm:@luxass/pi-personal
```

## What it does

The custom header is a rounded card with Pi's logo, the version, the project, and the model with its thinking level in Pi's thinking colors. Below them, two aligned columns list extension commands with short descriptions (`/resources`, `/find`, and `/btw`) and key hints. Each command shows only when an installed package registers it. Narrow panes stack the two columns, and very narrow panes drop the frame. The key hints follow your Pi keybindings. Apple Terminal gets the "Pi" wordmark instead of the logo, as in Pi.

The header replaces Pi's own, so Pi's ctrl+o startup help and the logo animation are not available. To use Pi's header instead, exclude `src/custom-header.ts` in the package entry in settings.json.

The `/resources` dialog lives in [`@luxass/pi-resources`](../resources/README.md). Install that package separately to keep the command.

The dependency policy tells the model to reuse existing code, installed dependencies, and platform APIs first. It requires explicit user approval before adding, replacing, or upgrading dependencies. Routine installs of existing dependencies remain allowed through Socket Firewall. This is a model instruction, not an enforced approval gate.

The Git interceptor sets non-interactive editor defaults for common Git operations such as commits, merges and rebases. It leaves commands such as `git status` and documentation searches unchanged. It blocks attempts to skip hooks, but allows a commit message to mention `--no-verify`. For complex shell input such as command substitutions and here-documents, it checks for bypasses without rewriting the command.

The Git interceptor preserves your commit signing settings for commits and rebases. It blocks common signing bypasses, including `--no-gpg-sign`, false values for `commit.gpgsign`, removal of that setting, and indexed Git configuration environment overrides. It also tells the model to stop and ask for help if signing fails. It does not enable signing where you disabled it. These shell checks are safeguards for common commands, not a complete security boundary.

The package also includes a package-manager interceptor and a worker configuration guard.

## GPT fast mode

Use `/fast on` to request priority processing for GPT models on OpenAI or Crow. Priority can cost more.
Use `/fast off` to stop or `/fast` to toggle. Other providers and models keep their usual settings.

Fast mode starts off unless you pass `--fast`, for example `pi --model crow/gpt-6.3-astra --fast`.
The command does not change the model or the thinking level.

The footer shows `⚡ Fast` when Pi requests priority. It does not confirm how the provider processed the request.
Use `/fast status` to see the tier the provider last reported.

For longer responses, the footer estimates output speed in tokens per second, for example `~60 tok/s`.
When the provider reports token counts, Pi replaces the estimate with the average over the output stream.
The average excludes reasoning tokens and the wait for the first output.

## Relay providers

Crow and Kev load independently. If you have a path filter for `src/crow/index.ts`, update it to `src/relay/crow/index.ts`. Crow's provider ID and login stay the same.

Kev is an optional text classifier for a private System One server. Run `/login` and choose Kev. Enter your HTTPS API base, such as `https://kev.example.com/v1`. A bare hostname with `https://` gets `/v1` automatically. At the secret prompt, enter the bearer key or a trusted Pi key command such as `!op read 'op://Private/Kev/token'`.

Pi stores the URL and key or command in its local `auth.json`. With a command, the resolved token stays out of that file. Only enter commands you trust: Pi executes them to obtain the key. Use `/logout` to forget the saved connection. For unattended use, `KEV_BASE_URL` and `KEV_API_KEY` still work without a saved login.

Kev does not appear in `/model` or replace TypeSafe's Jev. Ask Pi to use `kev/kev-latest` in Codemode, or call it from a Codemode script:

```js
const result = await models.classify(
  { provider: "kev", id: "kev-latest" },
  {
    state: "All 42 tests passed.",
    questions: {
      passed: {
        type: "bool",
        instructions: "Did the tests pass?",
        criteria: { true: "Passed", false: "Failed" },
      },
    },
  },
);
return result.errorMessage ?? result.answers;
```

Pi sends the supplied state and questions to your server only when you call the classifier. There is no automatic routing.

## Inline skill mentions

Pi loads a skill only when `/skill:name` starts the prompt. With this package, you can mention a skill anywhere:

```text
Open a PR with /skill:github, then commit with /skill:commit.
```

When you type `/` after a space, the editor suggests skills. When you send the prompt, each mentioned skill is loaded once and added before your text. Mentions inside inline code or code blocks are ignored. If a skill file cannot be read, the prompt is not sent and an error is shown.
