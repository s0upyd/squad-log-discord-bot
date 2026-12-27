# Squad Log

Notices when we turn up in Discord voice, tells whoever's missing, and posts a recap afterwards.

## 1. Create the bot in Discord

1. Go to <https://discord.com/developers/applications>, choose **New Application** and name it Squad Log.
2. On **General Information**, copy the **Application ID**.
3. On **Bot**, turn on **Presence Intent** and **Server Members Intent**, then choose **Save Changes** in the bar at the bottom of the page. Reload the page to check they stayed on.
4. Still on **Bot**, choose **Reset Token** and copy the token. It's only shown once. Treat it like a password.
5. Open this link with your Application ID in place of `APP_ID`, choose your server and approve:

   ```text
   https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot+applications.commands&permissions=117760
   ```

6. In your server, create a text channel called `game-sessions`. If it's private, add the bot to it.

## 2. Install it on Home Assistant

1. Make a full backup.
2. Go to **Settings > Apps > Install app** (older versions: **Settings > Add-ons > Add-on store**).
3. Open the three-dot menu, choose **Repositories**, paste in this repository's address and add it.
4. Find **Squad Log** in the store. If it isn't there, choose **Check for updates** and refresh the page.
5. Open it and choose **Install**. It is built on the device, so this can take several minutes.
6. On the **Configuration** tab, paste the bot token and save.
7. On the **Info** tab, turn on **Start on boot** and **Watchdog**, then **Start**.
8. Check the **Log** tab. It should end with `Posting in #game-sessions. All set.`

## 3. Everyone, once

- In Discord on the PC, open User Settings and turn on activity sharing (under Activity Privacy).
- Allow notifications for mentions from the server, on phones too.
- Don't use Invisible while playing, or the game won't be detected.

## Commands

| Command | What it does |
|---|---|
| `/up` | Say you're up for a game without joining voice |
| `/moment` | Save a line or a screenshot |
| `/pings on`, `/pings off` | Choose whether you get pinged |
| `/last` | Show the latest recap |
| `/stats` | Totals by game and person |

Replies to commands are only visible to whoever used them.

## Good to know

- Session length runs from when two people are first in the same voice channel to when they were last together. Sitting in voice alone doesn't count.
- A session under 15 minutes gets no recap, unless someone saved a moment.
- Everyone on the server counts as a player unless you fill in **Player IDs**. The log lists each person's ID.
- Voice is never recorded. Playing without joining voice is never stored or posted.
- All data is in the app's own storage and is included in Home Assistant backups. The app stops for a moment while it's backed up, then picks up where it left off.
- **Uninstalling the app can delete its session history.** Take a backup first.

## If something's wrong

| Log says | Do this |
|---|---|
| No bot token yet | Paste it in the Configuration tab and save |
| Discord rejected the bot token | Reset the token in the Developer Portal and paste the new one |
| Turn on Presence Intent... | Step 1.3 above |
| Not on any server yet | Use the invite link in step 1.5 |
| Can't find a text channel | Create `game-sessions`, or let the bot see it |
| Missing permissions | Give the bot those permissions in that channel |
| Seen in voice but not tracked | Add that name to Tracked games if you want it counted |

**The message mentions people but nobody gets a notification.** Discord doesn't notify you about a channel you're looking at, and it doesn't send pushes to phones while the desktop app is in use. Pings arrive as normal when you're away from Discord or it's idle. To test, close Discord on the PC and wait for the push on your phone. A mention that worked shows with a yellow highlight.

If Squad Log isn't in the app store, check the repository address, then look in **Settings > System > Logs > Supervisor**.

## Updating

When a new version is released, choose **Update** on the app's page. Use **Check for updates** in the app store if it hasn't shown up yet. Settings and history are kept.
