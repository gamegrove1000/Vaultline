# Simple App Test Report

**Automated Suite:** `npm.cmd test` (`tests/simpleApp.test.js` + full project suite)

| # | Check | Status | Notes |
| :--- | :--- | :--- | :--- |
| 1 | A new person can sign up, upload 5 photos, and find them in under 3 minutes | **PASS** | 3-step setup (`account.html`), direct `Upload photos` & `My photos` buttons on Home (`index.html`). |
| 2 | Home screen shows only greeting, 3 big buttons, and Laptop card | **PASS** | Verified in `index.html` and `src/home.js`. |
| 3 | No jargon words (`Host`, `vault`, `hash`, `pairing`, `queue`, `sync log`) on main screens | **PASS** | Verified across `index.html`, `gallery.html`, `account.html`, `devices.html`, and `host-app/index.html`. |
| 4 | "Send all photos to laptop" works online and shows waiting message offline | **PASS** | Verified in `tests/simpleApp.test.js` and `tests/transferChecks.test.js`. |
| 5 | Free up phone space refuses to delete anything not verified safe | **PASS** | Verified in `executeFreeUpSpace` (`src/restoreAndFreeSpace.js`). |
| 6 | Delete goes to Trash with Undo; Keys check & password recovery work | **PASS** | Verified in `tests/simpleApp.test.js`. |
| 7 | Smooth 60fps animations (`motion`) and `prefers-reduced-motion` simple fades | **PASS** | Verified in `src/smoothMotion.js` and `src/styles/base.css`. |
| 8 | Advanced settings still hold all hidden tools and nothing was deleted | **PASS** | Verified in `devices.html` (`Settings › Advanced`) and `host-app/index.html` (`Settings > Advanced`). |
