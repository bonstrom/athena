# Athena

Athena is a browser-based chat client. Use Node.js 20.19+ on the 20.x line, or Node.js 22.12 or newer, and run `npm ci` to install dependencies.

## Interface effects

Athena uses theme-colored focus glows, softly layered surfaces, a welcome-screen
logo halo, a sliding active-conversation marker, and brief feedback for copy,
pin, and save actions. New messages animate only as they arrive during a live
request; opening history or loading older messages does not replay entrances.
Streamed text is never animated token by token.

Live activity labels distinguish thinking, writing, web search, reading, and
tool execution. Debate panels highlight models while their requests are active.
Checklists include an animated progress bar, checkmark feedback, and a small
sparkle when every task is completed. Disable the sparkle under
**Settings > Appearance > Celebrate completed checklists** (saved on this device).

Animations and smooth scrolling respect the operating system/browser
**prefers-reduced-motion** setting. Background gradients remain static, and
status labels and completion counts convey state without relying on color.

## Available Scripts

In the project directory, you can run:

### `npm start`

Starts the Vite development server at [http://localhost:3000](http://localhost:3000), with hot updates as you edit.

### `npm test`

Runs the Jest suite once. Use `npm test -- --watch` for watch mode or `npm run test:coverage` for coverage.

### `npm run build`

Type-checks the app, then builds it to `build/` with the `/athena/` base path for GitHub Pages.

### `npm run deploy`

Runs the tests and production build before publishing `build/` to GitHub Pages.
