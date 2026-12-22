# Company Desk: director guide

For Grassy Knoll [14821] directors. About five minutes a day.

## First time
1. Make a **Limited** API key in Torn (Settings, API Keys). A Public key works for members, but directors need Limited to see company details, staff and stock.
2. Open Torn, tap **GK Co.**, paste the key, and tap **Verify and open**. That is the only time you type it. With **Remember my key** ticked (the default), the key is saved on this device and the desk signs you in by itself every time you open it. On Torn PDA the desk uses PDA's own key, so you never type one. Tap **Forget key** to remove it from the device.
3. If you used Company Desk 4.0.0, your train ledger and reports are already here.

## Every day
1. **Visit Torn once a day after 18:20 TCT.** The desk records the last company close by itself in the background (about 4 API reads, once a day, only while a Torn tab is in front). You don't need to open it for that. Price and advertising evidence needs every weekday, so a missed day delays it. To turn this off, go to Reports, Planning preferences; then open the desk once a day instead.
2. **Read Today from the top.** Red "!" items come first: cash shortfalls, empty shelves, a full train bank. Numbered items are things to do, and "i" items are for information. "Keep your current setup today" is a real answer: nothing cleared the evidence bar for a change.
3. **Check the tag on each item.**
   - *Reported*: Torn's number.
   - *Your ledger / Your reports*: what you recorded on this device.
   - *Estimate*: the desk's own model.
4. **Track profit in Reports, Profit tracker.** Tap *Week · by day*, *Month · by week* or *Year · by month*. Gross profit is sales minus stock cost; net also takes off wages and ads; *Net + trains* adds the train payments you logged. A close the desk did not read shows as *not recorded*.
5. **Next star.** Reports, Next star: days to the lower range and the middle of the next star, and typical weekly sales and customers at each star for your type. It refreshes itself weekly. Torn reviews stars every Sunday around 18:00 TCT, one star at a time; it is an estimate.
6. **Stock and price forecast.** The Stock table shows days of stock and flags anything over 30 days as too much. The price forecast (Estimate) uses your weekday pattern from Torn's daily reports; it only suggests a small test once its record is good.
7. **Company news.** Read by itself: training is logged for you, staff changes show on Today, and deposits/withdrawals are kept out of profit. Needs a Limited key.
8. **Make changes yourself in Torn.** The desk never buys, trains, moves staff, changes prices or moves money.

## Trains
- **Record every sale** when you agree it: buyer, one-time/weekly/monthly, and quantity, priced per train or as a flat package price.
- **Log payments and deliveries separately**, when they actually happen. A sale is not a payment, and a payment is not a delivery.
- **Training the news doesn't show:** log trains you use on your own staff by hand, and pick the employee. That keeps "Bank now" correct, measures your real trains per close, and, after the next close, measures how much one train adds to a stat. After 3 matching measurements the desk uses your measured figure instead of the +50/+25 assumption.
- **Training a buyer is logged for you.** When company news shows you trained a buyer who has an open sale, it is logged on that sale as a delivery. Give each sale the buyer's **Torn ID** (pick them from *Roster buyer*) so the match is exact; without an ID the desk matches by exact name. Anyone else you train counts as your own staff. Tap *Read company news now* in Reports for an immediate update.
- **Message buyer** on any sale opens Torn's message page addressed to that buyer with the status filled in (delivered, still owed, paid and outstanding). Check it and tap Send. The desk never sends it for you.
- Trains promised to buyers are set aside before the Team tab suggests any staff training. New hires can't be trained in their first 72 hours (Torn's Recruit status; GK keeps the same 3-day hold).
- **Reports, Operating picture** shows train payments received and sales booked next to company income, and company net with trains added (cash received, or sales booked). Log payments when they arrive so the cash line is right.
- **Back up everything** (Reports, Backup and exports) before clearing browser data or changing phones. Loading a backup adds to what is there, so it also joins a phone and a PC. Today reminds you weekly.
- **Unpaid buyers and ending deals** show on Today with a Message button.

## Team and hiring
- **Torn work / model.** The desk uses the Torn wiki's working-stat formula. If you completed **BUS2110**, Torn multiplies your employees' working stats by 1.2, so Torn's numbers run 1–4 points above the plain formula; the desk spots this by itself and says so. If Torn's number still differs, the desk looks for one stat adjustment that reproduces Torn for every employee and uses it (marked *Estimate*). If none fits but Torn scores everyone at or above the desk, the desk's numbers are treated as minimums (▲) and a move is shown only if it still wins clearly. Otherwise suggestions pause and name who doesn't match (⚠).
- **Job applications (hiring help).** Tap **Check applications** to score each active applicant in every position, compared with your weakest current employee in that position. Hiring is done by you in Torn.

## Prices and advertising
Prices and advertising **hold by default**. A change is suggested only when matched weekdays show a whole-company gain at another price. An optional one-step trial is offered only on request (Reports, Controlled trial). The same trial is not offered again within 90 days, whatever its result.

## If something looks wrong
Open **Reports, Diagnostics (safe to share)** and tap **Copy diagnostics**. It lists which Torn fields arrived, the gap between Torn's and the desk's working-stat numbers by position, and why daily sales are or aren't verified, with no names, IDs or money, so it is safe to paste to faction leadership. Directors in industries other than Candle Shop: please paste yours once so we can confirm your company reads correctly.
