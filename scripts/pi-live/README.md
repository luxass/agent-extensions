# Check an extension in a real Pi terminal

Run from the repository root in Rex with Node.js 24, `pi`, and `rex` on PATH. Use a fresh scenario name for each check. Do not overwrite another agent's handler.

1. Create `.pi-live/<name>.mjs`. Export a default Node HTTP handler `(request, response)` that reads the JSON body and simulates the model behavior you need. The server forwards only authenticated `POST /v1/chat/completions` requests. It listens on a random loopback port and does not forward traffic to a model service.
2. For a streamed reply, send `Content-Type: text/event-stream`. Write each chunk as `data: <JSON>` followed by two newlines. Use OpenAI Chat Completions chunks with `choices[0].index` set to `0`. Put text in `delta.content` or tool calls in `delta.tool_calls`. Finish with an empty delta and `finish_reason` set to `stop` or `tool_calls`, then end with `data: [DONE]` and two newlines. Handle follow-up requests after tool results. Use synthetic data only.
3. Launch the extension with the scenario name (without `.mjs`). For example, with `.pi-live/btw.mjs`:

   ```fish
   node scripts/pi-live/launch.ts packages/pi/btw/src/index.ts btw
   ```

4. Set `block` to the new ID in `block_ids[0]`, **not** `anchor_id`. Check that the pane shows `scripted` and the extension loaded. If the pane exited, stop. Never fall back to the focused pane.

   ```fish
   rex capture -b $block --trim
   rex send -b $block --submit /btw
   rex capture -b $block --trim
   rex send -b $block first
   rex send-key -b $block shift+enter
   rex send -b $block --submit second
   rex capture -b $block --trim
   ```

5. Compare the screen and the request with the expected behavior. Dismiss any dialogs, then run `rex send -b $block --submit /quit` from the controlling pane. Verify that the test pane closed. Pi's exit stops the server and removes its temporary home. Remove your local test files when finished.

The launcher starts Pi with a temporary working directory and profile, no saved session, no MCP or built-in tools, and only the requested extension. It clears inherited provider credentials. This is not a sandbox: handlers and extensions run as you and can access files and the network. Review them before running them. Never put secrets in scenarios or commit local test data.
