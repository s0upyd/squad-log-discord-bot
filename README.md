# Squad Log

A Discord bot for a small group of friends who play games together. It runs as a Home Assistant app (formerly add-on).

- Tells the others when someone joins voice, with a cooldown and quiet hours
- Keeps one live message showing who's on and what they're playing
- Posts a recap when everyone has left, with time per game, weekly streaks and saved moments
- Ignores anyone playing without joining voice, and never records audio

## Install

1. In Home Assistant, go to **Settings > Apps > Install app**.
2. Open the three-dot menu, choose **Repositories**, and add this repository's address.
3. Install **Squad Log** and follow [the setup steps](squad-log/DOCS.md).

## Develop

Needs Node 24 or later.

```sh
npm install
npm run check
npm test
```

To release, raise `version` in `squad-log/config.yaml` and push. Home Assistant offers the update after its next check, or straight away with **Check for updates**.

The bot token belongs in the app's Configuration tab. Never commit it.
