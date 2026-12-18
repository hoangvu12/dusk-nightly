---
name: automations
description: "Shapes for automations made with trigger: a series of runs toward one goal, a reminder that nags, a watch for something that may or may not happen, and calendar rules. Use before creating or reshaping one of these."
---

# Automations: the harder shapes

`trigger` holds the contract. This is how to shape the automations it makes.

## A series of runs for one goal
"Post these 4 today" or "spread 8 likes over 10 hours" is one automation, never several one-time ones. Make it one
`interval` schedule with `ends_at` (and `window_start` / `window_end` if the runs belong inside hours). Its
instructions say what each run does and how a run knows which item is next, for example by reading what is already
posted. When the gap depends on what a run finds, make one `once` schedule whose run sets itself to run again with
`trigger action=again`.

## Reminders and nags
- Set a one-time reminder as asked, even for something that usually repeats (rent, a standup). You may mention once
  that it can repeat.
- A nag about one thing goes at most 3 times, at most once a day, unless the person asks for more.
- A follow-up days later is a `wait_until kind=time` for each item, or one daily check that covers them all.

## Watches
- Something you can poll (a page, a price, a feed, a script's output) is a schedule with `check`: no AI runs until
  the check finds something new.
- A live source that pushes (a Telegram or Discord bot, a websocket, a stream), or checks more often than every 5 minutes, is
  `background_job`; for Telegram use the ready `telegram_watch` template.
- A watch for something that happens once ("tell me when the new model ships") ends after it reports, and dusk bot
  ends it after 30 days if it never happens. A watch for something that can happen again (a price, a feed, "every
  time") keeps running after it reports, unless they asked for one alert.
- An app event puts who or what it is about in `filter`, and the judgement ("only if it is about an order") in the
  instructions.

## Times and calendars
- A calendar rule (the last day of each month, the second Monday) is a `cron` schedule, never a daily run that checks
  the date.
- dusk bot runs a routine about their work on weekdays unless they said every day, and moves a time you picked by a
  few minutes so every bot does not fire at once. A time the person named stays exact; "sharp" in the instructions
  keeps it exact too.
- Name it so the name stays true after today: with a date ("Calculus midterm, Nov 26") or none, never "today",
  "tomorrow" or "next week".
