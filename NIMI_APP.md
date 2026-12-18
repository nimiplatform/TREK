# TREK

TREK is a local-first travel planner for organizing trips, day-by-day itineraries, places on interactive maps, packing checklists, trip budgets, to-dos, and reservations.

## First Steps

1. Open TREK to explore the pre-loaded starter trip (**Kyoto & Osaka Autumn Trip**) with day-by-day stops, map coordinates, packing items, and budget entries—no server or account login required.
2. Switch between **Plan**, **Lists** (Packing & To-Do), **Costs**, **Bookings**, and **Dashboard** to edit stops, check off packed gear, track expenses, or create new trips.
3. Click **AI Concierge** in the top navigation bar to generate a custom day-by-day itinerary or smart packing recommendations grounded in your active trip, then click **Apply to Trip** to insert the generated days, places, and packing items directly into your trip.

## AI Setup and Connection

- Browsing, editing, creating trips, maps, packing lists, and budgets work immediately in guest preview with no sign-in required.
- AI generation uses your Nimi Runtime via the `concierge` (`text.generate`) model slot. When you click **Generate** or select the model pill while disconnected or before configuring a model, Nimi Center opens so you can connect your Nimi PC or choose a model.

## Data Storage and Privacy

- Your trips, days, places, assignments, packing lists, budgets, to-dos, and preferences are stored locally in your browser's IndexedDB (`Dexie`) on this device.
- No TREK backend server, database, or cloud account is required.
- When you invoke the AI Travel Concierge, only your prompt and a concise summary of the active trip context are sent to your configured Nimi Runtime model.
- Map tiles are fetched from public map tile providers when online.

## Limitations

- Real-time multi-user server collaboration, server-side OAuth/MCP integrations, email ingestion, and self-hosted backup jobs from upstream self-hosted TREK are not active in this local-first browser edition.
- Place geocoding without an external key uses built-in local search and manual coordinates.

## Help and Source

- Upstream project: https://github.com/liketrek/TREK
- Nimi adaptation repository and issue tracker: https://github.com/nimiplatform/TREK/issues
- License: GNU Affero General Public License v3.0 (https://www.gnu.org/licenses/agpl-3.0.html)
