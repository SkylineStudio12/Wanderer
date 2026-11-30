# Wanderer: Booking.com extension

Sends the hotels of a Booking.com search (with your filters) to Wanderer's **Compare stays**: name, total price and price per night, rating, number of reviews, area, distance, room, breakfast, free cancellation, photo and link.

## Install (Chrome on a computer, once)

1. Download this repository (Code → Download ZIP) and unzip it, or use your clone.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. **Load unpacked** → choose the `extension` folder.

## Use

1. On booking.com, search (destination, dates, guests) and apply your filters.
2. Press **Send N hotels to Wanderer** (bottom right). Untick the ones you don't want and check the group name.
3. **Send** opens Wanderer with the import preview; press **Apply**. Hotels are placed on the map from their name and area (about one per second).
4. In Compare stays, sort by **most places nearby** to see which hotel is closest to your "To visit" places.

Booking shows 25 hotels per page: scroll or go to the next page and send again. Hotels already in Compare stays are matched by name and only updated.

**Settings** (in the panel): the Wanderer address (default `https://skylinestudio12.github.io/Wanderer/`) and, optionally, a trip id.

When Booking changes its pages, some fields may stop being read; the selectors are at the top of `readCards()` in `booking.js`.
