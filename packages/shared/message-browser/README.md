# @luxass/message-browser

[Message Pins](../../pi/pin/README.md) and [Session Search](../../pi/session-search/README.md) use this library for message text, clipboard cleanup, navigation keys, and responsive previews. Install either extension or both. You do not need to install this library separately.

The extensions discover each other through Pi's `luxass:session-pins:v1` event when Search opens. Pins owns the session metadata. Search can read the pinned entry IDs and toggle a pin in the active session. The library stores no messages and does not open a database.
