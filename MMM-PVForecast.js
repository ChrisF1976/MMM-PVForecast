Module.register("MMM-PVForecast", {

    defaults: {

        provider: "solcast",

        // Zeilen "PV Jetzt" und "Akku" anzeigen (nur mit Fronius)
        showLiveData: true,

        // Maßstab der Balken (voller Balken = "guter Tag").
        // "auto" = wolkenloser Tag für das aktuelle Datum, berechnet aus
        //          latitude und arrays (passt sich der Jahreszeit an)
        // Zahl   = fester Wert in kWh, z. B. 55
        maxDailyYield: "auto",

        // Nur bei maxDailyYield "auto": Anteil der Sonneneinstrahlung, der
        // nach Verlusten (Wechselrichter, Wärme, Kabel, Verschmutzung) als
        // Strom ankommt. Höher = längerer Maßstab = kürzere Balken.
        // Typisch 0.75 - 0.90
        performanceRatio: 0.85,

        // Zeitfenster (Serverzeit), in dem Forecast-APIs abgerufen werden.
        // false = rund um die Uhr
        activeHours: {
            start: "07:00",
            end: "21:00"
        },

        updateInterval:
            120 * 60 * 1000
    },

    start() {

        this.dataLoaded =
            false;

        this.forecast = {

            today: 0,
            tomorrow: 0,

            peakPower: 0,
            peakTime: "--:--",

            expectedYield: 0,

            actualYield: 0,

            deltaPercent: 0,

            batterySoc: 0,

            currentPV: 0,

            hasFronius: false
        };

        this.sendSocketNotification(
            "PVFORECAST_CONFIG",
            this.config
        );
    },

    notificationReceived(
        notification,
        payload
    ) {

        if (
            notification ===
            "MODULE_DOM_CREATED"
        ) {

            this.updateDom(
                1000
            );
        }
    },

    socketNotificationReceived(
        notification,
        payload
    ) {

        if (
            notification !==
            "PVFORECAST_DATA"
        ) {

            return;
        }

        this.forecast =
            payload;

        this.dataLoaded =
            true;

        this.updateDom(
            1000
        );
    },

    getStyles() {

        return [

            "MMM-PVForecast.css"
        ];
    },

    batteryIcon(soc) {

        if (soc >= 88) return "fa-battery-full";
        if (soc >= 63) return "fa-battery-three-quarters";
        if (soc >= 38) return "fa-battery-half";
        if (soc >= 13) return "fa-battery-quarter";
        return "fa-battery-empty";
    },

    //
    // Ertrag eines wolkenlosen Tages (kWh) für das angegebene Datum.
    // Einfaches Clear-Sky-Modell (Meinel) + isotrope Transposition auf
    // die Modulebene jedes Arrays, Performance Ratio aus der Config.
    //
    clearSkyYield(date) {

        const lat = Number(this.config.latitude);
        const arrays = Array.isArray(this.config.arrays)
            ? this.config.arrays
            : [];

        if (!isFinite(lat) || arrays.length === 0) {

            return 0;
        }

        const rad = Math.PI / 180;

        const start = new Date(date.getFullYear(), 0, 0);
        const dayOfYear = Math.floor((date - start) / 86400000);

        const decl =
            23.45 * rad * Math.sin(2 * Math.PI * (284 + dayOfYear) / 365);

        const phi = lat * rad;

        const stepMin = 10;
        const dtHours = stepMin / 60;

        const pr = Number(this.config.performanceRatio);

        const performanceRatio =
            isFinite(pr) && pr > 0 ? pr : 0.85;
        const albedo = 0.2;

        let total = 0;

        for (let m = 0; m < 24 * 60; m += stepMin) {

            // Stundenwinkel in wahrer Sonnenzeit (Mittag = 0)
            const hourAngle = ((m + stepMin / 2) / 60 - 12) * 15 * rad;

            const sinElev =
                Math.sin(phi) * Math.sin(decl)
                + Math.cos(phi) * Math.cos(decl) * Math.cos(hourAngle);

            if (sinElev <= 0) {

                continue;
            }

            const elev = Math.asin(sinElev);
            const elevDeg = elev / rad;

            // Sonnenazimut, 0 = Nord, 180 = Süd
            const cosAz =
                (Math.sin(decl) - sinElev * Math.sin(phi))
                / (Math.cos(elev) * Math.cos(phi));

            let sunAz = Math.acos(Math.max(-1, Math.min(1, cosAz)));

            if (hourAngle > 0) {

                sunAz = 2 * Math.PI - sunAz;
            }

            const airMass =
                1 / (sinElev + 0.50572 * Math.pow(elevDeg + 6.07995, -1.6364));

            const dni = 1353 * Math.pow(0.7, Math.pow(airMass, 0.678));
            const dhi = 0.1 * dni;
            const ghi = dni * sinElev + dhi;

            for (const a of arrays) {

                const kwp = Number(a.peakPower) || 0;
                const tilt = (Number(a.tilt) || 0) * rad;
                const az = (a.azimuth !== undefined ? Number(a.azimuth) : 180) * rad;

                const cosAoi =
                    sinElev * Math.cos(tilt)
                    + Math.cos(elev) * Math.sin(tilt) * Math.cos(sunAz - az);

                const poa =
                    dni * Math.max(0, cosAoi)
                    + dhi * (1 + Math.cos(tilt)) / 2
                    + ghi * albedo * (1 - Math.cos(tilt)) / 2;

                total += poa / 1000 * kwp * performanceRatio * dtHours;
            }
        }

        return total;
    },

    // Wert in kWh, der einem vollen Balken entspricht
    barScale() {

        const fixed = Number(this.config.maxDailyYield);

        if (isFinite(fixed) && fixed > 0) {

            return fixed;
        }

        const key = new Date().toDateString();

        if (this.scaleCache && this.scaleCache.key === key) {

            return this.scaleCache.value;
        }

        const value = this.clearSkyYield(new Date());

        this.scaleCache = { key, value };

        return value;
    },

    getDom() {

        const wrapper =
            document.createElement("div");

        wrapper.className =
            "pvforecast";

        if (!this.dataLoaded) {

            wrapper.innerHTML = `
                <div class="pv-card">
                    <div class="pv-loading">
                        Loading PV Forecast...
                    </div>
                </div>
            `;

            return wrapper;
        }

        const f = this.forecast;

        const providerName =
            f.source === "solcast"
                ? "Solcast"
                : f.source === "openmeteo"
                    ? "Open-Meteo"
                    : "Forecast.Solar";

        // Voller Balken = guter (wolkenloser) Tag zur aktuellen Jahreszeit.
        // Ohne Anlagendaten: Fallback auf den größeren der beiden Werte.
        const scale =
            this.barScale()
            || Math.max(f.today, f.tomorrow, 1);

        const pct = (v) =>
            Math.max(0, Math.min(100, (v / scale) * 100));

        const todayWidth = pct(f.today);
        const tomorrowWidth = pct(f.tomorrow);

        // Fortschritt heute: tatsächlicher Ertrag (nur mit Fronius)
        const actualWidth =
            f.hasFronius ? pct(f.actualYield || 0) : 0;

        // deltaPercent ist bisher das Verhaeltnis Ist/Soll in % (100 = exakt).
        // Anzeige als echte Abweichung: -12.0 % bzw. +44.2 %
        const delta =
            f.deltaPercent - 100;

        const deltaClass =
            delta >= 0
                ? "pv-positive"
                : "pv-negative";

        const deltaText =
            (delta >= 0 ? "+" : "")
            + delta.toFixed(1)
            + " %";

        wrapper.innerHTML = `

        <div class="pv-card">

            <div class="pv-header">

                <div class="pv-title">
                    <i class="fa fa-sun"></i>
                    <span>PV Forecast</span>
                </div>

                <div class="pv-provider">
                    ${providerName}${f.stale ? " (alt)" : ""}
                </div>

            </div>

            <div class="pv-forecast-row">

                <div class="pv-label">Today</div>

                <div class="pv-bar">
                    ${f.hasFronius ? `
                        <div
                            class="pv-bar-fill pv-bar-forecast"
                            style="width:${todayWidth}%;"
                        ></div>
                        <div
                            class="pv-bar-fill pv-bar-actual"
                            style="width:${actualWidth}%;"
                        ></div>
                    ` : `
                        <div
                            class="pv-bar-fill"
                            style="width:${todayWidth}%;"
                        ></div>
                    `}
                </div>

                <div class="pv-value">
                    ${f.today.toFixed(1)} kWh
                </div>

            </div>

            <div class="pv-forecast-row">

                <div class="pv-label">Tomorrow</div>

                <div class="pv-bar">
                    <div
                        class="pv-bar-fill"
                        style="width:${tomorrowWidth}%;"
                    ></div>
                </div>

                <div class="pv-value">
                    ${f.tomorrow.toFixed(1)} kWh
                </div>

            </div>

            <div class="pv-peak-row">
                <span class="pv-peak-left">
                    <i class="fa fa-chart-bar pv-icon"></i>
                    <span class="pv-peak-label">Peak</span>
                </span>
                <span class="pv-peak-value">${f.peakPower.toFixed(1)} kW</span>
                <span class="pv-peak-time">at ${f.peakTime}</span>
            </div>

            <div class="pv-separator"></div>

            <div class="pv-stat-row">
                <span class="pv-stat-left">
                    <i class="fa fa-bolt pv-icon"></i>
                    <span class="pv-stat-label">Actual</span>
                </span>
                <span class="pv-stat-value">${f.actualYield.toFixed(1)} kWh</span>
            </div>

            <div class="pv-stat-row">
                <span class="pv-stat-left">
                    <i class="fa fa-bullseye pv-icon"></i>
                    <span class="pv-stat-label">Expected</span>
                </span>
                <span class="pv-stat-value">${f.today.toFixed(1)} kWh</span>
            </div>

            <div class="pv-stat-row">
                <span class="pv-stat-left">
                    <i class="fa fa-chart-line pv-icon"></i>
                    <span class="pv-stat-label">Delta</span>
                </span>
                <span class="pv-stat-value ${deltaClass}">${deltaText}</span>
            </div>

            ${this.config.showLiveData ? `

                <div class="pv-separator"></div>

                <div class="pv-live-grid">

                    <div class="pv-live-card">
                        <i class="fa fa-solar-panel pv-live-icon"></i>
                        <div class="pv-live-text">
                            <div class="pv-live-label">PV Now</div>
                            <div class="pv-live-value">
                                ${(f.currentPV * 1000).toFixed(0)} W
                            </div>
                        </div>
                    </div>

                    <div class="pv-live-card">
                        <i class="fa ${this.batteryIcon(f.batterySoc)} pv-live-icon"></i>
                        <div class="pv-live-text">
                            <div class="pv-live-label">Battery</div>
                            <div class="pv-live-value">
                                ${f.batterySoc} %
                            </div>
                        </div>
                    </div>

                </div>

            ` : ""}

        </div>
        `;

        return wrapper;
    }

});
