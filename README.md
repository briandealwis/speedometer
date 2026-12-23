# Train Speedometer

**Open it here: https://briandealwis.github.io/speedometer/**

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

A window seat helps. In tunnels the last reading is dimmed until the signal returns. Devices without GPS, such as most laptops, get a rough estimate at best, and often no speed at all.

If the page says it only has a rough position, your device is locating itself from Wi-Fi or mobile masts instead of GPS. Some trains have coated windows that block GPS. The speed is then a very rough average, marked with ≈, and can be far off. Hold the phone right against the window, and check that precise location is on for your browser.

Without a usable GPS speed, acceleration comes from the phone's motion sensor. Allow motion access when asked, then hold the phone still in front of you, facing the way the train is going. If your seat faces the other way, tick **I'm facing backwards**. Curves, slopes and moving the phone affect the reading.

The session survives a reload. **Reset session** clears it.

## Privacy

There is no server or tracking. Your history stays in your browser. While the map is on, OpenStreetMap receives requests for the map tiles around you; turn the map off to avoid that and save data.

## Publishing

The page is plain HTML, CSS and JavaScript with no build step. In the repository, go to **Settings → Pages**, choose **Deploy from a branch**, then pick the branch and the `/ (root)` folder.

To run it locally: `python3 -m http.server`, then open http://localhost:8000.

## Credits

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Map display by [Leaflet](https://leafletjs.com) (BSD 2-Clause, included in `vendor/leaflet`).
