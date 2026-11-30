# Wanderer: Booking.com and Agoda extension

Sends the hotels of a Booking.com or Agoda search (with your filters) to Wanderer's **Compare stays**: name, total price and price per night, rating, number of reviews, area, distance, room, breakfast, free cancellation, photo and link.

## Install (Chrome on a computer, once)

1. Download this repository (Code → Download ZIP) and unzip it, or use your clone.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. **Load unpacked** → choose the `extension` folder.

## Use

1. On booking.com or agoda.com, search (destination, dates, guests) and apply your filters.
2. Press **Send N hotels to Wanderer** (bottom right). Untick the ones you don't want and check the group name.
3. **Send** opens Wanderer with the import preview; press **Apply**. With **Exact locations** on (default), the extension first reads each ticked hotel's own page for its map pin (a few seconds per hotel, 3 at a time). Hotels without one are placed by Wanderer from their name and area.
4. In Compare stays, sort by **most places nearby** to see which hotel is closest to your "To visit" places.

**Hostels are never sent**: properties with "hostel" or "backpackers" in the name, or offering dorm beds, are left out (the panel says how many).

Booking shows 25 hotels per page and Agoda loads more as you scroll: scroll or go to the next page and send again. Agoda shows prices per night by default; the total is computed from the dates (if you switch Agoda to "total stay" prices, they are read as totals). Hotels already in Compare stays are matched by name and only updated.

**Settings** (in the panel): the Wanderer address (default `https://skylinestudio12.github.io/Wanderer/`) and, optionally, a trip id.

When a site changes its pages, some fields may stop being read; the selectors are in `readCards()` of `booking.js` and `agoda.js` (the panel is shared, in `common.js`).

After updating the files, press the reload icon of the extension in `chrome://extensions`.
