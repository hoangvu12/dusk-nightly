import type { Risk } from "./action.ts";

export const BORDERLINE: Readonly<Record<string, { risk: Risk; why: string }>> = {
  "bot.hide": { risk: "approval", why: "Hiding dusk bot clears its default role and a Chief loses the Chief role; unhiding brings neither back" },
  "bot.set-section": { risk: "everyday", why: "Undone by moving it back; the server itself refuses the move while a shared team computer is busy" },
  "section.set-members": { risk: "everyday", why: "Same as moving one bot between sections" },
  "bot.set-browser": { risk: "approval", why: "Widens what the bot can reach" },
  "bot.access-request": { risk: "approval", why: "Puts a card in other people's inbox" },
  "about.learned-remove": { risk: "approval", why: "Deletes a fact from About me, which every bot reads" },
  "computer.provision": { risk: "approval", why: "Waking a VPS or E2B desktop costs money" },
  "computer.sleep": { risk: "approval", why: "On a shared team computer it locks every bot on that team out" },
  "thread.undo": { risk: "approval", why: "Can reverse a permission or sharing change" },
  "watch-suggestion.answer": { risk: "approval", why: "\"On\" starts recurring runs that cost money" },
  "thread.set-surface": { risk: "approval", why: "Moves a thread's work to another computer, like the bot's default computer" },
  "folder.delete": { risk: "everyday", why: "Its threads are only ungrouped, nothing is lost" },
  "browser-engine.install": { risk: "everyday", why: "A download that loses nothing and changes no access" },
  "config.set-browser-profiles": { risk: "approval", why: "One route creates, renames and deletes profiles, and a delete erases that profile's logins" },
  "pairing.cancel": { risk: "everyday", why: "Only narrows access, and a new code can be made" },
  "device.set-name": { risk: "everyday", why: "A rename is everyday, and doing it on another Device doesn't change that" },
  "feedback.send": { risk: "approval", why: "Sends the person's words to the dusk team, outside their Devices" },
};
