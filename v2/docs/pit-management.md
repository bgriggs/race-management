# Pit management

The feature definition, as given by Brian on 2026-12-14. The UI and TypeScript models in `web/src/app/pit` are built against this, on mock data, before any backend work.


**Terms**
- Stint: one driver's continuous time in the car. A driver change resets the stint.
- A stint can include several fuel stops (stop and go) with the same driver.
- A fuel stop is not always a full fill. Late in a race they may dump one 6 gallon jug for about 20 more minutes to save pit time.

**Crew chief use cases**
- Know when to pit a car to refuel.
- Optionally set the time to pit a car.
- Optionally set a car's range in minutes.
- Prioritize which fuel source determines range (fuel flow meter, ECU calculation, and so on).

**Constraints**
- Some cars have fuel-used telemetry; some sources are accurate, some not; some need an adjustment factor learned from how much fuel went in at a stop.
- Fuel level senders are unreliable (slosh).
- Some cars are time only.
- Drivers differ enough to change range (slower drivers get better economy).
- Comms loss between car and pit/cloud means falling back to a timed-only stop.

**What the crew chief needs to see**
- Range in minutes and estimated laps, with min/max or a confidence interval. They sometimes stretch on purpose to reach the finish or drop a stop.
- A race timeline with the number of fuel stops.
- Whether to pit if a full course yellow or code 35/60 comes out at any moment.

**UI**
- 1 to 4 cars shown at once. He pictures horizontal bars per car with time on the x axis.

**Race status inputs (may or may not be available)**
- Flag states, driver name, automatic pit messages from timing.
- Idea: geofence the pit box per race; car GPS detects pit lane entry, pit box and pit exit, to reset stints with less manual entry.
- Driver name from timing changes the stint automatically. Otherwise manual entry, with a config option to assume a driver change when time in the box exceeds X seconds.
- Flags extend range: red adds the stopped time; yellow and code 35/60 use a factor such as +50% range for that period.

**Decisions so far**
- At a fuel stop the crew records the number of gallons that went in the car. The entry has a switch that defaults to "filled full", pre-filled with the gallons a fill should take; switched off, the stop is a splash and the crew enters the gallons. A fill to full pins the fuel on board to the tank capacity and gives the measured fuel used since the last known level.
- The series we race impose no minimum fuel-stop time and no maximum driver stint time. When to stop and when to change drivers is entirely the team's call, so the plan is driven by fuel alone.
- "Pit by" is the low range estimate minus a per-car reserve, so it is the time the crew can trust. The expected run-dry time is shown beside it as the latest the car could stretch to.
- There is no planned driver order. The driver is chosen at the stop, the timeline shows only who has driven, and future tanks are projected on the car's baseline range.
- The caution call (pit or stay out) follows one rule: pit when it does not add a stop. The screen shows the numbers beside it so the crew can overrule it: gallons a fill would take, the range it adds, and the stop count either way.
- A fill to full corrects the estimates automatically, and the screen shows what changed. Between two full tanks the gallons added are exactly what the car used. That measured use replaces the configured full-tank range for the time model and the adjustment factor of each fuel-used sensor (flow meter, ECU). All fills to full in the race count equally. A factor the crew types by hand wins until the next fill to full.
- A driver's fuel factor is learned, not typed. Every driver starts at 1.0. When a driver runs a whole tank alone (full tank to full tank), their burn against the car's average becomes their factor, and the estimate uses it whenever they are in the car. A tank shared between drivers teaches nothing about either of them.
- Only one thing flags a car for attention: race data (timing or the geofence) shows the car pitted and left, and the crew has not recorded the fuel that went in. Pit-by getting close, lost telemetry and disagreeing sources are shown as numbers but do not flag the car. Until the fuel is recorded, the estimates assume the car left with a full tank, and the range is marked as assumed. The fill that follows cannot correct anything, because the gallons at the unrecorded stop are unknown.
- The crew chief does all of this on a laptop at the pit wall, including recording the fuel. There is no separate phone or tablet screen.
- When race data detects a stop but gives no driver name, the driver is entered on the same form as the fuel. It defaults to no change, or to "driver changed, pick who" when the car sat in the box longer than the car's configured seconds. Until someone picks, the driver is unknown, and that tank teaches nothing about any driver.
- When timing gives no flag data, the crew sets the flag with buttons in the header: Green, Yellow, Code 35/60 and Red. A click applies from now. The start and end of every flag can be typed as time of day in the Flag times dialog, opened with "Edit times" under the buttons or by clicking a flag on the timeline. Flags can be added, changed and removed there. Each must be inside the session so far, must not run into the next, and only the last can still be out. Code 35 and code 60 are one flag, because they stretch the fuel the same way.
- A car's fuel settings (tank size, starting full-tank range, reserve, fuel sources with their order and factors, caution factors, the assume-a-driver-change time) live on the car and are reused every race. At the end of a race the corrected range and sensor factors are offered back as the car's new starting values. Driver fuel factors are not offered back, because they are relative to whoever shared the car in that race.
- A stop that was recorded wrong is fixed by clicking it on the timeline, which reopens its form with gallons, full or splash, and driver editable. A stop the crew logged by hand can also be deleted. Stops from race data cannot be deleted.
- Data entry happens in modal dialogs over the board, not inline in the car's row. That covers logging, recording and editing a stop, and Adjust.
- A fuel jug is always 6 gallons, for every car. It is a fixed value, not a setting.
- The team runs one or two cars in a race. The board keeps full-height rows, one per car, with no compact or summary layout.
- When race data shows a car in the pits, its row shows "In pits" with a running timer. No dialog opens by itself. Log stop opens that stop while the car is in the box, so the fuel can be typed during the stop. The "Fuel not recorded" banner appears only once the car has left without it.
- A time ahead is shown as a countdown first, then the time of day, as in "in 56 min · 2:05 PM". Race time comes last and small, because the timeline axis is in race time. Times in the past (stops, stints, flags) stay in race time.
- The big number on each car is the Pit by countdown ("Pit in 56 min"), with the time of day beside it. The range, its low and high, and the laps sit smaller underneath.
- A stop can carry one optional free-text note, such as a tire or oil. There is no checklist of pit work. A stop with a note shows a pencil mark on the timeline, and the note is in its hover text.
- Each car has a Race log button that opens a dialog with a table: the start and every stop, with race time, time of day, time on track before it, time in the box, fuel, driver and note. Each stop row can open that stop for editing. A summary line gives the stop count, gallons recorded and total time in the box.
- A stop's times can be edited: when the car came in, as time of day so nobody has to convert to race time, and how long it sat in the box. The race time shows beside it. In a session that runs past midnight the time is taken on the day nearest the stop. This works for detected stops and for stops logged by hand, and a new stop can be logged at an earlier time than now. The driver change made at the stop moves with it. A stop cannot be moved before the start, past now, or across the stop before or after it.
- Time of day is the clock the pit wall speaks. The timeline axis is marked in clock times, and stops, stints, flags, alerts and tooltips give time of day. Race time is kept as the Elapsed and Remaining figures in the header, as a small second figure beside times ahead, and as a column in the race log.
- The crew sets the green flag time, as time of day, from the dashboard header. A session's start on the Events page is the scheduled start. Once the green flag time is set, the session clock and its length run from it. A late green flag does not shorten the race: an 8 hour race that goes green at 9:07 ends at 5:07. There is no separate checkered flag time to set. The race clock also keeps running under a red flag, and the race is not extended for it. A red flag only stops the fuel burn in the estimates. It cannot be set later than the first stop, flag or driver change already recorded, and it can be cleared to go back to the scheduled start. Once Red Mist timing is connected, the green flag time comes from it, and the typed time is the fallback. There is no one-click "green flag now" button.
- The Race log dialog has a drive time table: for each driver entered on the car, time on track, number of stints and longest stint. Time in the pit box is not counted. A driver who has not driven yet is listed as "Not yet", so it is clear who is short of seat time. Staying in through a fuel stop is still one stint.
- When the crew corrects the times of a stop that timing or the geofence detected, the crew's times win and stay, whatever race data sends afterward. The stop keeps what race data said (`PitStop.reportedTimes`) and is marked "edited" in the stop dialog, the race log and the timeline tooltip. The dialog has a button to go back to race data's times. The same rule is meant for the green flag time once it comes from Red Mist.
- A detected stop that never happened, such as a geofence glitch, is set aside with "Not a stop" in the stop dialog. It drops out of the timeline, the estimates and the alert, the driver change assumed at it is undone, and it stays set aside if race data sends it again (`PitStop.dismissed`). The race log lists what was set aside, each with a Restore button. A drive-through is different: it stays a stop, recorded with no fuel. A stop the crew logged by hand is deleted, not set aside.
- When race data reports a stop the crew already logged by hand, the two become one stop. They are the same visit when their times in the pits come within two minutes of each other. The crew's fuel, driver and note are kept. Race data's times are used, unless the crew typed the times, and then the typed times stay with race data's kept beside them as on any edited stop. This rule lives in `PitStore.detectStop`, the entry point for stops from race data, together with the rules that an edited stop keeps its times and a set-aside detection stays set aside. Only tests call it until Red Mist is connected.
- Adjust on the dashboard holds only what changes during a race: the planned pit time, the range override, the reserve, and the fuel channel order, on/off and factors. Tank size, full tank range, caution range factors and the assumed driver change time are changed in the Garage only. Adjust shows them as one line of text with a link to the Garage.
- Each car's plan is worked out on its own. There is no warning when two cars are due in the pits at the same time. Not wanted for now.
- The fuel in the pits is tracked for the event. The crew counts what is on hand, and records more as it arrives (`RaceEvent.pitFuel`). Fuel recorded at stops comes off it, in every session of the event, and a stop with no fuel recorded comes off as the fill to full the estimates assume. The dashboard header shows the gallons in the pits now and how much is spare after every car's remaining stops in the session on screen, or how much it is short, in red. The Pit fuel dialog shows the working, takes new entries and lists the log. A later count replaces the running figure, so the crew can correct drift by counting again. Later sessions of the event are not counted in the need: the warning is for the session on screen only, because more fuel can be fetched between races.
- There is no export or print view of the race log for now. Getting it out of the app is decided once the backend keeps it.
- There is no maximum stint length or drive time limit. The board shows the stint time and the crew watches it.
- Each car on the dashboard can be collapsed with the arrow beside its number. A collapsed car shows the head line, when to pit, a Log stop button, a short form of the unrecorded fuel alert, and the three timeline lanes. The range sources, corrections, the other buttons and the figures under the timeline are hidden. The choice is kept in the browser (`localStorage`), per car.
- The top header of the app shows the active event by name on every page. Clicking it opens a dialog that lists the team's events with their dates, sessions and cars, and picking one makes it active (`PitStore.selectEvent`). The event opens on the session running now, else the next one to start, else its last one. The dialog links to the Events page for adding and editing.
- The pit page has a telemetry table above the timeline, modeled on the old site's car
  status table: one line per car of the active event, one column per channel the user
  chose. Columns are picked in a dialog from the channels the event's cars send (search,
  grouped by category, with the cars that send each one), and can be renamed, reordered
  (drag the heading, or Move left and Move right in the column's dialog) and removed. A car
  that does not send a channel shows a dash. A car that stopped sending keeps its last
  values, dimmed, with "signal lost". The table can be collapsed. It runs on mock channels
  for now (`web/src/app/channels/`), with the old system's channel names. Columns are kept
  in the browser until there is a backend. There is one column set for the whole team,
  not one per user as the old site had.
- The main page is called Dashboard and lives at `/dashboard`. It was called Pit wall, at `/pit`, which still redirects. The code keeps the `pit` folder and `PitWall` component names.
- The dashboard embeds Red Mist live timing between the telemetry table and the timeline, as the old site did: an iframe of `https://redmist.racing/timing/{eventId}` with `embed=1&hideHeader=1&groupClass=1&fontSize=1`, plus the access code for a private event. It shows when the active event has a Red Mist event ID. An event linked by organization only shows a prompt to set the ID, until the backend is connected to Red Mist and can find the live event. The frame collapses, and its bottom edge can be dragged to resize it.
- A race is set up by hand, inside an event. See "Events and sessions" below.

## Events and sessions

An event is a race weekend. It holds the Red Mist link, the cars and drivers the team brought, and any number of sessions. A session is a practice, a qualifying or a race, with a name, a start time and a length. An event can hold several races. The dashboard shows one session at a time, picked in its header or opened from the Events page.

Each session has its own stints, stops and flags. A stop logged in practice does not show up in the race. Each session also says who starts in each car.

Practice and qualifying sessions are there to calibrate before the race. Calibration is done by hand, with the "Pre-race calibration" button each car has on the dashboard in a practice or qualifying session:

- The car starts the session with a full tank. After the session the crew fills it again and types how many gallons went in. That is what the car used.
- The crew types what each fuel channel read as fuel used. The channels are the car's flow meter and ECU.
- Each channel's factor becomes the gallons that went in over its reading. With 6 gal in, an ECU reading of 5 gal gives the ECU a factor of 1.20, and a flow meter reading of 5.5 gal gives it 1.09.
- Saving puts the factors on the car, so the race starts from them. Fills to full during the race still correct them.
- A channel left blank is not changed. A factor below 0.70 or above 1.40 is flagged as a likely typo but can still be saved.

The calibration only sets the channel factors. It does not set the full-tank range, which is decided: the range is learned from fills to full during the race. It does not touch the level sender either. In a race, the offer to keep corrected values on the car still appears when the race is over.

The Red Mist link follows the old implementation (`services/cloud/Cloud.Shared/Database/Models/Race.cs`, `ui/race-management-cloud/src/app/settings/races`, ADR-0008):

- Event ID: optional. When set, it takes precedence over the organization.
- Organization: optional, picked from the list Red Mist returns. It is for the time before the event ID is known. With only the organization set, its currently live event is followed.
- Access code: optional, up to 6 characters, only for private events.
- The event stores an IANA time zone for its session times, picked from a US list.

Carried over from the old design but not built yet: the activation window (30 minutes before the start to 30 minutes after the end, extended while Red Mist reports the event live), the organization list loaded from Red Mist, and mapping Red Mist sessions to these sessions. In the mock, session times are in the laptop's own time zone and the organizations are placeholders.

Events and sessions are edited in modal dialogs on the Events page. An event always has at least one session, and there is always at least one event. A new event starts with one race the next day at 9:00 for 8 hours.

## Garage

The Garage page holds what the team keeps from event to event: its cars and one list of drivers. Both are edited in modal dialogs.

- A car has a number, an optional name, the tank size, the full-tank range, the reserve, the fuel channels fitted (flow meter, ECU, level sender) with a factor for the flow meter and ECU, the caution range factors, the time in the box after which a driver change is assumed, and its usual drivers.
- A driver has a name and a fuel factor. The factor belongs to the driver, not to an event, so what is known about a driver carries over.
- An event picks its cars from the garage and its drivers from the team list. A car's usual drivers are only the default offered when the car is added to an event.
- A car or driver that is entered in an event cannot be deleted.
- Typing a new range or channel factor in the garage means fills before that moment do not override it. A channel factor typed under Adjust on the dashboard counts the same.
- The priority order of a car's fuel channels is still set under Adjust on the dashboard. A channel added in the garage goes ahead of Time.

The Races and Cars pages of the first skeleton are gone. Their server endpoints remain but nothing in the web app calls them.

