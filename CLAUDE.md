# What's on Bristol: notes for Claude

Ben's private "things to do" picker for Bristol. Site at https://whats-on-bristol.kat-mail.workers.dev/<SITE_KEY>/ (secret link, stored as a repo secret; never commit it).

## How it fits together
- `site/index.html` reads `site/data.json` (classes/events) and `site/sauna.json` (sauna slots). Don't change the page design unless asked.
- `worker/index.js`: Cloudflare Worker. Serves `site/` only under `/<SITE_KEY>/`; `POST api/recheck` dispatches `sauna.yml` (30-min cooldown, max 8/day); `GET api/status`.
- `.github/workflows/sauna.yml`: daily 08:47 UTC + workflow_dispatch. Runs `scrapers/sauna.js`, then `scrapers/alerts.js sauna`, commits `site/sauna.json`, then calls `deploy.yml`.
- `.github/workflows/deploy.yml`: `wrangler deploy` + Worker secrets. Runs on push to `site/**`, `worker/**`, `wrangler.jsonc`, and when called. Pushes made by `GITHUB_TOKEN` inside a workflow don't trigger other workflows, so refresh workflows call deploy.yml themselves.
- `scrapers/alerts.js <kind> <report file> <outcome>`: reads the scraper's last stdout line `{..., failed:[ids], errors:{id:msg}}`, opens one GitHub issue per failed source (label `source-broken`), closes it when the source works again. Use kind `listings` for the listings scraper.
- Scraper conventions (see `scrapers/sauna.js`): Playwright Chromium, one page per source in parallel, each source with a timeout; a failing source keeps its previous data (future items only) and is reported in `failed`; `ONLY=a,b` env var runs just those sources for testing; never invent data.

## Current task: listings scraper (`scrapers/listings.js` + `.github/workflows/listings.yml`)
Replaces a Claude scheduled task that read these sources with a browser. Build it source by source, easiest first, testing each locally with `ONLY=<id> node scrapers/listings.js site/data.json /tmp/out.json` and comparing with the current `site/data.json`. Sources that aren't built yet must keep their current items (treat as "not attempted", not failed). Suggested order: bpw, commpottery, mudworks, terra (Squarespace/WooCommerce/Shopify JSON) → artspace, albany, bendy, crc, chancecounters (simple pages) → ae (Bookwhen) → haven (Arketa) → arnolfini, knitclub (Headfirst) → craftfolks → wildclay → lifedrawing, drawingclub (Eventbrite) → rwa → fishponds (Bookeo iframe, hardest; may need its API). potstop is a holding page.
Workflow: daily (pick a time), `workflow_dispatch`, same shape as sauna.yml (alerts kind `listings`, commit `site/data.json`, then call deploy.yml). Ben is on a Pro plan and watching usage: keep runs efficient.

### Window and output
Sessions from today to 20 days ahead (London time, naive local times). Also future multi-week courses, multi-day workshops and masterclasses (within ~6 months) in `courses`.
data.json shape (write one item per line):
```
{"updated":"YYYY-MM-DDTHH:MM" (London),
 "sources":[{"id","name","url","until"}] in order: ae, artspace, albany, bendy, haven, crc, lifedrawing, rwa, drawingclub, arnolfini, chancecounters, knitclub, craftfolks, fishponds, wildclay, bpw, terra, mudworks, potstop, commpottery
   (until = last date listed YYYY-MM-DD; "weekly" for albany, bendy, crc, chancecounters; short phrase for knitclub when empty, potstop, commpottery),
 "events":[{"id":"<source>-<n>","source","title","start","end" or null,"venue","url","price":"£x"|"from £x"|"Free"|null,"tags":[...],"beginner":bool,"note"?}] sorted by start,
 "hidden":[{"title","source","start","reason"}],
 "courses":[{"source","title","start":"YYYY-MM-DD","when","venue","price","places":"N places left"|null,"url","tags","mixed"?}] sorted by start,
 "course_notes":[...]}
```
Keep the source names/urls currently in data.json.

### Sources
- **ae** AE Dance + Fitness: bookwhen.com/aedancefitness. Rows `tr[data-hook=agenda_list_item]`, `data-event="ev-xxxx-YYYYMMDDHHMMSS"`. Text like "6pm GMT 🔥 Commercial (Beginners) - The Big Act (Studio 1) / TERM 6": title before " - " minus emoji and "/ TERM n", venue after. 60 min; price = Individual Class Booking; url = the bookwhen page. "Course:" rows are courses: future ones go in courses, ones under way are hidden ("Multi-week course already under way"). Availability: fetch `/aedancefitness/e/<eventId>`, find tr.ticket "Individual Class Booking", JSON of `.booking_button` data-attrs; hide if available_spaces 0 or sold_out. If no future courses: course_note {"source":"ae","text":"AE Dance + Fitness hasn't listed next term's courses yet. Their current 7-week Total Beginner courses are under way.","url":"https://bookwhen.com/aedancefitness"}.
- **artspace** artspace.uk/venue/the-island/dance-space/: dated list, per-event url, price; venue "The Island (Dance Space)"; end null.
- **albany** albanycentre.org/classes: weekly timetable (times, prices, booking links); repeat weekly. Venue "The Albany Centre".
- **bendy** thebendystudio.com/timetables-booking/: weekly; venue "The Bendy Studio" (or "Portishead"); no prices; url = timetable page unless class has own Bookwhen/Bookaby link.
- **haven** app.arketa.co/iframe/thehaven/schedule ("Show More" for later days). "HH:MM GMT • (N min)", "Title | Type | Intensity", teacher, button (Sign Up/Waitlist/Not Available). Title = first segment; note = other segments joined " · " + " · with <teacher>". Venue "The Haven"; url https://www.thehavenwellness.co.uk/classes. Hide Waitlist/Not Available/Full/Sold out.
- **crc** cliftonrunningclub.com/crcsessions: weekly. Keep only "CRC Social Run" and "CRC Run Fitness" (yoga → hidden "Yoga", Bristol HIIT Fitness → "HIIT"). Venue "Water tower, Clifton Down", Saturday social runs "Victoria Rooms, Clifton Triangle". Social: price "Free", note "Easy, social pace · varied distances" (+ " · coffee and pastries after" Sat), url https://www.cliftonrunningclub.com/freesocialruns. Run Fitness: price null, note "Coached, mixed ability · members (£50/month) or book a taster", url https://www.cliftonrunningclub.com/freetaster. tags [running], beginner true.
- **chancecounters** chanceandcounters.com/events/769/: Social Gaming weekly Tue 18:00–23:00, £5, venue "Chance & Counters, Gloucester Road", note "Board game drop-in · come solo or in a small group and get matched with other players · no booking", [games], beginner true; repeat weekly unless page says stopped/skipped.
- **lifedrawing** Eventbrite eventbrite.co.uk/e/life-drawing-in-bristol-tickets-1362812842899, Hamilton House, Stokes Croft, usually Thu 18:30–20:30. Dates via "Check availability" (checkout iframe, cards `CompactCalendar_compactChoiceCardContainer`; price = available, "Sold out" = full; price is General Admission total e.g. "£13.70"). Prefer an Eventbrite JSON/API route if one works. note "Untutored, live model · all abilities · materials provided"; mention special sessions. Also check eventbrite.co.uk/e/portrait-life-drawing-in-bristol-tickets-1980567768511 (Whitmore Tap) for new dates.
- **rwa** rwa.org.uk drawing-school-course collection (Shopify `.json`): Wednesdays 18:30–20:30, £16 drop-in, venue "RWA, Queen's Road, Clifton". Only dates inside a stated term; a term block can be a course [art].
- **drawingclub** Eventbrite eventbrite.co.uk/e/weekly-drawing-club-bristol-free-central-tickets-1013863301427: Tue 18:00–21:00, "The Robin Hood, St Michael's Hill", Free, note "Chat and draw, upstairs in the pub · free · bring your own materials"; series end in __NEXT_DATA__ basicInfo.endDate.
- **arnolfini** headfirstbristol.co.uk/checkout/uwe-adult-life-drawing: "Tuesday, 26th January 2027 - 18:30" + Get Tickets/Sold Out; 18:30–20:00, £8, venue "Arnolfini".
- **knitclub** headfirstbristol.co.uk/checkout/bristol-knit-club-events (needs JS): about twice a month; title "Bristol Knit Club", venue "Watershed Bar", Free, note "Knit, crochet and chat · bring your own project · knowing the basics recommended · mostly 20s/30s", [craft], beginner false. Often "No events found".
- **craftfolks** craftfolks.co.uk/whatson; each /product-page/<slug> has "When … Where … Price". Sewing Open Studio (/product-page/sewing-open-studio): dates in a Date dropdown, 6–9pm, £25, note "Bring a project · machines and overlockers · all levels · community rate £15". Craft/Club via Headfirst, "from £8". Venue "Craft/Folks, Portland Square". beginner unless "Intermediate". Two-day workshop in window = session on first day with note giving both dates; later ones = courses. Hide sold out / out of stock; ignore gift card.
- **fishponds** fishpondspottery.co.uk/classes#book: Bookeo widget in a cross-origin iframe; products Throwing Taster (£65), Handbuilding Taster (£45), courses (£280), masterclasses, Throwing Drop-in (£30, note "Two hours on the wheel with a teacher on hand · for people with some throwing experience"). "N Available" / "FULL". 2 hours. url https://fishpondspottery.co.uk/classes#book.
- **wildclay** wildclaystudios.com/potteryworkshops: calendar iframe from plugin.eventscalendar.co (open its src, read shadowRoot text). Keep only "Wheel throwing workshop" (£55, 2h); everything else is hand-building → hidden.
- **bpw** bristolpotteryworkshops.co.uk `/wp-json/wc/store/v1/products?per_page=100`: names carry date/time; is_in_stock false = sold out; ignore vouchers; url = permalink; "N weeks"/"2 Days" = courses.
- **terra** bookwhen.com/throwing-on-the-wheel: 2h, £66, venue "Terra Café"; availability as ae with ticket "Throwing On The Wheel". Courses: terracafe.co.uk/terra-ceramics/p/7-week-throwing-course-evening?format=json, item.variants (qtyInStock 0 = sold out).
- **mudworks** workshops mudworksbristol.com/workshops; Open Access mudworksbristolopenaccess.as.me/?appointmentType=category%3AOpen+Access (Acuity; "N spots left"): title "Open Access studio session", note "Self-directed wheel and studio time, technicians on hand · for people with some pottery experience", url https://www.mudworksbristol.com/open-studio-sessions, venue "Mudworks (Windmill Hill)". Courses: weekly-pottery-courses/p/<slug>?format=json variants. Object-named workshops (mug, nerikomi dish, plate, pinch/coil, lamp base, mushrooms, jewellery, lanterns) = hand-building.
- **commpottery** thecommunitypottery.co.uk `/collections/classes-and-workshops/products.json`: courses (dates in body_html; available false = sold out; price null). until "only multi-week courses and private sessions".
- **potstop** potstop-pottery.co.uk: holding page; until "website being rebuilt, bookings by email (potstop@hotmail.co.uk)" unless a timetable appears.

### Hide rules (reason in quotes)
- All: kids/teens/adolescents/children/juniors ("Kids / teens"); mums/mamas/pregnancy/post-natal/babies ("Mums / pregnancy"); men's or senior ("Men's / senior"); waitlist/sold out ("Waitlist / sold out").
- Weekday daytime (Mon–Fri starting before 17:00) for artspace, craftfolks, knitclub and all pottery ("Weekday daytime"); weekends fine.
- ae: musical theatre, tap, pointe, burlesque, heels, salsa, (Int/Adv), (Adv), advanced — except Contemporary Floorwork (kept).
- artspace: duplicates of AE ("Contemporary Floorwork with AE Dance + Fitness"; "Commercial (Beginners)" same day/time as AE's at The Island) → "Same class as AE listing".
- albany: hoop, acro jam, chinese pole. bendy: hoop, yoga, pole (incl. flying pole, pole heels), open practice.
- haven: "gentle" in title/type except Yin Yoga and Pilates/Reformer; food events (dessert, cheese, coffee, brunch, supper, "table for").
- Pottery and clay workshops at craftfolks: hand-building only ("Hand-building"); keep mixed throwing+hand-building and open-access/drop-in wheel sessions (Ben has throwing experience).
- Courses: same rules; hide hand-building-only (keep mixed with "mixed": true); hide weekday-daytime.

### Tags and beginner
pottery, craftfolks, knitclub = [craft]; crc = [running]; lifedrawing, rwa, arnolfini, drawingclub = [art]; chancecounters = [games]. Others by title: yoga = yoga|vinyasa|hatha|somatic; pilates = pilates|reformer|"fusion:"; aerial = silks|rope|aerial|straps; acro = acro|handstand; strength = strength|workout|resistance|core|weights|sweaty mess|barre fit|conditioning; dance = ballet|commercial|lyrical|contemporary|jazz|floorwork|fusion dance|free to be|vogue|ballroom|latin|disco|dance; meditation = meditat. Reformer never yoga; Fusion: Yoga + Pilates = [yoga,pilates]; Kitchen Disco, Ballet Barre Fit = [dance,strength]; Aerial Conditioning = [aerial,strength]; else [other].
beginner = title has beginner, beg/, improvers, open level, mixed, intro, foundations, all levels, community, open ballroom or taster; or any Albany class except Aerial Conditioning; any crc, art or games session; any craftfolks not "Intermediate". knitclub false.
