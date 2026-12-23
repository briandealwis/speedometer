# Train Speedometer

**Open it here: https://briandealwis.github.io/speedometer-/**

A small web page that shows how fast your train is going, using your phone's GPS.

- Current speed in km/h or mph
- Acceleration and deceleration in m/s²
- Minimum and maximum speed of the session
- Past speed as a chart (last 5 minutes, 30 minutes or the whole session)
- Current location, with an OpenStreetMap map you can turn on or off

## Using it

1. Open the link on your phone and press **Start**.
2. Allow location access, with precise location on.
3. Keep the page open. Browsers stop GPS updates when the page is in the background, so the screen is kept awake while it runs, where the browser supports that.

A window seat helps. In tunnels the last reading is dimmed until the signal returns. Devices without GPS, such as most laptops, only get a rough estimate based on changes in position.

The session survives a reload. **Reset session** clears it.

## Privacy

There is no server or tracking. Your history stays in your browser. While the map is on, OpenStreetMap receives requests for the map tiles around you; turn the map off to avoid that and save data.

## Publishing

The page is plain HTML, CSS and JavaScript with no build step. In the repository, go to **Settings → Pages**, choose **Deploy from a branch**, then pick the branch and the `/ (root)` folder.

To run it locally: `python3 -m http.server`, then open http://localhost:8000.

## Credits

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Map display by [Leaflet](https://leafletjs.com) (BSD 2-Clause, included in `vendor/leaflet`).
