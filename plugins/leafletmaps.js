/*
	leafletmaps.js - krpano Leaflet Maps Plugin (for krpano 1.20.x)

	A replacement for googlemaps.js / bingmaps.js with the same plugin API that
	the krpano virtual tour skin (vtourskin.xml) uses:

		addspot / addstylespot, activatespot, pantospot, zoomtospotsextent,
		zoomin, zoomout, setzoom, setcenter, removespot, removeallspots,
		events: onmapready, onmapmoved, onmapzoomed

	Map images:  OpenStreetMap, ArcGIS World Imagery, ArcGIS Street Map
	Needs:       ./leaflet/leaflet.js and ./leaflet/leaflet.css (+ images/) next to this file

	Radar:       <radar visible="true" size alpha fillcolor fillalpha linewidth linecolor linealpha dragable headingoffset /> sub-node of the map layer
	Links:       <maplink name title lat lng url target icon /> nodes in tour.xml = extra pins that open another tour / page
	NOT included (yet): tooltips on mapspots (skin_settings.tooltips_mapspots), radar.zoomwithmap
*/

function krpanoplugin()
{
	var local = this;
	var krpano = null;
	var plugin = null;
	var basepath = "";

	var L = null;
	var map = null;
	var mapdiv = null;
	var tilelayer = null;

	var spots = {};
	var activespotname = null;
	var pendingfit = false;
	var internal = false;

	var PIN = "data:image/svg+xml;utf8," + encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">' +
		'<path fill="#66AAFF" stroke="#224488" stroke-width="1" d="M 16,2.5 C 11,2.5 6.5,6 6.5,11 6.5,15 9,18 16,28 23,18 25.5,15 25.5,11 25.5,6 21,2.5 16,2.5 Z"/>' +
		'</svg>');

	var PROVIDERS = {
		openstreetmaps: {
			url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
			attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
			maxNativeZoom: 19
		},
		arcgis_worldmap: {
			url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
			attribution: '&copy; <a href="https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9" target="_blank" rel="noopener">Esri World Imagery</a>',
			maxNativeZoom: 18,
			labels: true
		},
		// UNOFFICIAL Google tiles (the same url as in mapa_nova.html) - not covered by Google's terms of use, can be blocked any time
		google_hybrid: {
			url: "https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}&hl=sk",
			subdomains: "1",		// mt1 only - the host that works in mapa_nova.html
			attribution: "&copy; Google",
			maxNativeZoom: 20
		},
		arcgis_streetmap: {
			url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
			attribution: '&copy; <a href="https://www.arcgis.com/home/item.html?id=3b93337983e9436f8db950e38a8629af" target="_blank" rel="noopener">Esri Street Map</a>',
			maxNativeZoom: 18
		}
	};


	// place names / roads overlay for the satellite image
	var LABELS = {
		url: "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
		attribution: "Esri Boundaries &amp; Places"
	};
	var labellayer = null;

	var LABEL_CSS = ".krpano-leaflet-label{font:bold 12px Arial,Helvetica,sans-serif; color:#222; background:rgba(255,255,255,0.88); border:0; border-radius:3px; padding:2px 6px; box-shadow:0 1px 3px rgba(0,0,0,0.4); white-space:nowrap;}" +
		".krpano-leaflet-label:before{display:none;}";


	// ---------------------------------------------------------------- helpers

	function esc(s)
	{
		return ("" + s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	}

	function num(v, d)
	{
		v = parseFloat(v);
		return isNaN(v) ? d : v;
	}

	function tob(v)
	{
		if (typeof v === "string") v = v.toLowerCase();
		return v === true || v === "true" || v === "yes" || v === "on" || v === 1 || v === "1";
	}

	function isset(code)
	{
		return code !== null && code !== undefined && code !== "" && code !== "null";
	}

	function trace(level, msg)
	{
		try { krpano.trace(level, "leafletmaps.js - " + msg); } catch (e) {}
		try { if (window.console && console.log) console.log("leafletmaps.js - " + msg); } catch (e) {}
	}

	// call krpano actions code, with the plugin as 'caller' (like the googlemaps plugin does)
	function callkr(code)
	{
		if (!isset(code)) return;
		// callwith() sets the 'caller' reliably (the skin uses caller.addspot(...) in onmapready)
		var path = plugin.getfullpath ? plugin.getfullpath() : ("layer[" + plugin.name + "]");
		try { krpano.call("callwith(" + path + ", " + code + ")"); }
		catch (e) { trace(3, "error in action: " + e); }
	}

	function getbasepath(p)
	{
		p = "" + (p || "");
		if (/\.js(\?.*)?$/i.test(p))
			p = p.substring(0, p.lastIndexOf("/") + 1);
		else if (p.length > 0 && p.charAt(p.length - 1) !== "/")
			p += "/";
		return p;
	}

	// the folder of this plugin file (the 'pluginpath' of registerplugin is only the xml node name, e.g. "layer[skin_map]")
	function findbasepath()
	{
		var u = isset(plugin.url) ? "" + plugin.url : "%VIEWER%/plugins/leafletmaps.js";

		try { if (krpano.parsepath) u = krpano.parsepath(u); } catch (e) {}

		if (u.indexOf("%") >= 0)
		{
			// placeholder not resolved: %VIEWER% is the folder of the krpano viewer script (tour.js, krpano.js, ...)
			var viewer = "";
			var scripts = document.getElementsByTagName("script");
			for (var i = 0; i < scripts.length; i++)
			{
				var src = scripts[i].src || "";
				if (/\/(tour|krpano)[^\/]*\.js(\?.*)?$/i.test(src))
				{
					viewer = src.substring(0, src.lastIndexOf("/") + 1);
					break;
				}
			}
			u = u.replace("%VIEWER%/", viewer).replace("%VIEWER%", viewer);
		}

		return getbasepath(u);
	}

	function parseedge(e)
	{
		e = ("" + (e || "center")).toLowerCase();
		var names = {
			lefttop: [0, 0], top: [0.5, 0], righttop: [1, 0],
			left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
			leftbottom: [0, 1], bottom: [0.5, 1], rightbottom: [1, 1]
		};
		if (names[e]) return names[e];
		var p = e.split("|");
		if (p.length === 2) return [num(p[0], 0.5), num(p[1], 0.5)];
		return [0.5, 0.5];
	}


	// ---------------------------------------------------------------- plugin registration

	local.registerplugin = function(krpanointerface, pluginpath, pluginobject)
	{
		krpano = krpanointerface;
		plugin = pluginobject;
		basepath = findbasepath();
		trace(1, "loading Leaflet from " + basepath + "leaflet/");

		plugin.registerattribute("lat", 0.0, function(v){ if (map && !internal) map.setView([num(v, 0), num(plugin.lng, 0)], map.getZoom(), {animate:false}); });
		plugin.registerattribute("lng", 0.0, function(v){ if (map && !internal) map.setView([num(plugin.lat, 0), num(v, 0)], map.getZoom(), {animate:false}); });
		plugin.registerattribute("zoom", 10, function(v){ if (map && !internal) map.setZoom(num(v, 10), {animate:false}); });
		plugin.registerattribute("maptype", "satellite", function(){ tilefallback = false; if (map) settiles(); });
		plugin.registerattribute("tileprovider", null, function(){ tilefallback = false; if (map) settiles(); });
		plugin.registerattribute("tileurl", null);
		plugin.registerattribute("maplabels", true, function(){ if (map) settiles(); });		// place names over the satellite image
		plugin.registerattribute("spotlabels", "always", function(){ if (map) { for (var n in spots) syncspot(spots[n]); for (var j = 0; j < maplinkitems.length; j++) labelmaplink(maplinkitems[j]); } });	// always | hover | none

		// plugin API
		plugin.addspot          = addspot;
		plugin.addstylespot     = addstylespot;
		plugin.activatespot     = activatespot;
		plugin.pantospot        = pantospot;
		plugin.zoomtospotsextent = zoomtospotsextent;
		plugin.removespot       = removespot;
		plugin.removeallspots   = removeallspots;
		plugin.setcenter        = setcenter;
		plugin.setzoom          = setzoom;
		plugin.setmaptype       = setmaptype;
		plugin.zoomin           = function(){ if (map) map.zoomIn(); };
		plugin.zoomout          = function(){ if (map) map.zoomOut(); };

		loadleaflet(createmap);
	};

	local.unloadplugin = function()
	{
		try { if (map) map.remove(); } catch (e) {}
		try { if (mapdiv && mapdiv.parentNode) mapdiv.parentNode.removeChild(mapdiv); } catch (e) {}
		map = null;
		mapdiv = null;
		spots = {};
		plugin = null;
		krpano = null;
	};

	local.onresize = function(width, height)
	{
		if (map) refreshsize();
	};


	// ---------------------------------------------------------------- loading Leaflet

	function loadleaflet(callback)
	{
		if (window.L && window.L.map)
		{
			callback();
			return;
		}

		var css = document.createElement("link");
		css.rel = "stylesheet";
		css.href = basepath + "leaflet/leaflet.css";
		document.getElementsByTagName("head")[0].appendChild(css);

		var js = document.createElement("script");
		js.src = basepath + "leaflet/leaflet.js";
		js.onload = callback;
		js.onerror = function(){ trace(3, "cannot load " + js.src); };
		document.getElementsByTagName("head")[0].appendChild(js);
	}


	// ---------------------------------------------------------------- map

	function createmap()
	{
		if (!plugin) return;		// unloaded while loading

		L = window.L;

		var style = document.createElement("style");
		style.appendChild(document.createTextNode(LABEL_CSS));
		document.getElementsByTagName("head")[0].appendChild(style);

		mapdiv = document.createElement("div");
		mapdiv.style.cssText = "position:absolute; left:0; top:0; width:100%; height:100%; z-index:0;";
		plugin.sprite.appendChild(mapdiv);

		// don't let the pano react on the user interaction with the map
		var stop = function(e){ e.stopPropagation(); };
		["mousedown", "touchstart", "pointerdown", "wheel", "mousewheel", "DOMMouseScroll", "click", "dblclick"].forEach(function(ev)
		{
			plugin.sprite.addEventListener(ev, stop, false);
		});

		// the skin has its own zoom buttons (skin_settings.maps_zoombuttons)
		var skinzoom = tob(krpano.get("skin_settings.maps_zoombuttons"));

		map = L.map(mapdiv, {
			center: [num(plugin.lat, 0), num(plugin.lng, 0)],
			zoom: num(plugin.zoom, 10),
			zoomControl: !skinzoom,
			attributionControl: true,
			maxZoom: 20
		});

		settiles();

		bindtaps();

		map.on("moveend zoomend", function()
		{
			if (!plugin) return;
			internal = true;
			try
			{
				var c = map.getCenter();
				plugin.lat = c.lat;
				plugin.lng = c.lng;
				plugin.zoom = map.getZoom();
			}
			finally { internal = false; }
		});
		map.on("move", function(){ callkr(plugin && plugin.onmapmoved); });
		map.on("zoom", function(){ callkr(plugin && plugin.onmapzoomed); });

		// keep the map in sync with size changes of the layer (also when hidden/shown again)
		if (window.ResizeObserver)
		{
			new window.ResizeObserver(function(){ refreshsize(); }).observe(mapdiv);
		}

		refreshsize();
		setTimeout(refreshsize, 0);

		// add the spots that were added before the map was ready
		for (var name in spots) syncspot(spots[name]);

		addmaplinks();

		trace(1, "map ready, onmapready=" + plugin.onmapready);
		callkr(plugin.onmapready);

		// safety net: when the skin did not add any spots, build them from the scenes (scene lat/lng)
		setTimeout(populatefromscenes, 800);

		readradarcfg();
		startradarloop();
	}

	function populatefromscenes()
	{
		if (!map || !plugin) return;
		for (var n in spots) return;		// the skin has added spots already

		var cnt = parseInt(krpano.get("scene.count"), 10) || 0;
		var found = 0;

		trace(1, "loaded xml: " + krpano.get("xml.url") + " (" + cnt + " scenes)");

		for (var i = 0; i < cnt; i++)
		{
			var lat = krpano.get("scene[" + i + "].lat");
			var lng = krpano.get("scene[" + i + "].lng");
			trace(1, "scene[" + i + "] " + krpano.get("scene[" + i + "].name") + " lat='" + lat + "' lng='" + lng + "'");
			if (isNaN(parseFloat(lat)) || isNaN(parseFloat(lng))) continue;

			var scenename = krpano.get("scene[" + i + "].name");
			var spotname = "spot" + i;

			krpano.set("scene[" + i + "].mapspotname", spotname);		// used by the skin to activate/pan on scene changes

			var spot = addspotinternal(spotname, lat, lng, krpano.get("scene[" + i + "].heading"), null, false, null, null, null, null);
			spot.jsclick = (function(sn, spn)
			{
				return function()
				{
					activatespot(spn);
					krpano.call("skin_hidetooltips(); skin_loadscene(" + sn + ",get(skin_settings.loadscene_blend)); skin_updatescroll(); delayedcall(0.5,skin_showmap(false));");
				};
			})(scenename, spotname);

			found++;
		}

		trace(1, "skin did not add spots - created " + found + " spot(s) from " + cnt + " scene(s)");

		if (found > 0)
		{
			var cur = krpano.get("xml.scene");
			var curspot = cur ? krpano.get("scene[" + cur + "].mapspotname") : null;
			if (isset(curspot)) activatespot(curspot);
			zoomtospotsextent();
		}
	}

	function refreshsize()
	{
		if (!map) return;
		map.invalidateSize({animate:false});
		if (pendingfit) zoomtospotsextent();
	}

	var tilefallback = false;		// true after the selected provider did not load any tile and the default one was used instead

	function settiles()
	{
		var prov = null;

		if (!tilefallback && isset(plugin.tileurl))
		{
			prov = {url: "" + plugin.tileurl, attribution: "", maxNativeZoom: 18};
		}
		else
		{
			var name = (!tilefallback && isset(plugin.tileprovider)) ? ("" + plugin.tileprovider).toLowerCase() : null;
			prov = name ? PROVIDERS[name] : null;

			if (!prov)
			{
				// googlemaps-style 'maptype'
				var mt = ("" + plugin.maptype).toLowerCase();
				prov = (mt === "normal" || mt === "roadmap" || mt === "road" || mt === "map") ? PROVIDERS.openstreetmaps : PROVIDERS.arcgis_worldmap;
			}
		}

		var provname = "custom tileurl";
		for (var k in PROVIDERS) if (PROVIDERS[k] === prov) provname = k;
		trace(1, "tile provider: " + provname + " (attribute tileprovider='" + plugin.tileprovider + "', maptype='" + plugin.maptype + "')" + (tilefallback ? " [fallback]" : ""));

		if (tilelayer) map.removeLayer(tilelayer);
		if (labellayer) { map.removeLayer(labellayer); labellayer = null; }

		var layer = tilelayer = L.tileLayer(prov.url, {
			attribution: prov.attribution,
			maxZoom: 20,
			maxNativeZoom: prov.maxNativeZoom || 18,
			subdomains: prov.subdomains || "abc"
		}).addTo(map);

		// report failing tiles and don't leave the map blank when the selected provider does not work at all
		var loaded = 0, failed = 0;
		layer.on("tileload", function(){ loaded++; });
		function giveup()
		{
			if (!plugin || !map || tilefallback || layer !== tilelayer || loaded > 0 || prov === PROVIDERS.arcgis_worldmap) return;
			tilefallback = true;
			trace(2, "tiles of '" + provname + "' do not load - falling back to the default Esri map");
			settiles();
		}

		layer.on("tileerror", function(e)
		{
			failed++;
			if (failed === 1) trace(2, "tile failed to load: " + (e && e.tile ? e.tile.src : "?"));
			if (failed >= 4) giveup();
		});

		// small maps have only a few tiles and hanging requests give no error at all
		setTimeout(function(){ if (failed > 0) giveup(); }, 6000);

		if (prov.labels && tob(plugin.maplabels))
		{
			labellayer = L.tileLayer(LABELS.url, {
				attribution: LABELS.attribution,
				maxZoom: 20,
				maxNativeZoom: 18,
				zIndex: 5
			}).addTo(map);
		}
	}


	// ---------------------------------------------------------------- radar

	// The direction cone on the active spot: it shows where the panorama looks at (view.hlookat + spot heading)
	// and how wide (view.hfov). Settings come from the <radar> sub-node of the map layer.
	var radarmarker = null;
	var radarspot = null;
	var radarkey = "";
	var radarsize = 0;
	var radarcfgtime = 0;
	var radarsig = "";
	var radarloop = false;
	var radarcfg = {visible: false, size: 100, alpha: 0.5, fillcolor: "#ffffff", fillalpha: 1.0, linewidth: 0, linecolor: "#ffffff", linealpha: 0, dragable: true, headingoffset: 0};

	function tocolor(v, d)
	{
		var n = Number(v);		// "0xFFFFFF" => 16777215
		if (v === null || v === undefined || v === "" || isNaN(n)) return d;
		return "#" + ("000000" + Math.max(0, Math.min(0xFFFFFF, n | 0)).toString(16)).slice(-6);
	}

	function readradarcfg()
	{
		var base = plugin.getfullpath ? plugin.getfullpath() : ("layer[" + plugin.name + "]");

		function g(attr, d)
		{
			var v = null;
			try { v = krpano.get(base + ".radar." + attr); } catch (e) {}
			if ((v === null || v === undefined || v === "null" || v === "") && plugin.radar) v = plugin.radar[attr];
			return (v === null || v === undefined || v === "null" || v === "") ? d : v;
		}

		radarcfg = {
			visible:       tob(g("visible", false)),
			size:          Math.max(20, num(g("size", 100), 100)),
			alpha:         num(g("alpha", 0.5), 0.5),
			fillcolor:     tocolor(g("fillcolor", null), "#ffffff"),
			fillalpha:     num(g("fillalpha", 1.0), 1.0),
			linewidth:     num(g("linewidth", 0), 0),
			linecolor:     tocolor(g("linecolor", null), "#ffffff"),
			linealpha:     num(g("linealpha", 0), 0),
			dragable:      tob(g("dragable", true)),
			headingoffset: num(g("headingoffset", 0), 0)
		};
		radarsig = JSON.stringify(radarcfg);
	}

	function makeradarhtml(S)
	{
		var R = S / 2;
		return '<svg xmlns="http://www.w3.org/2000/svg" width="' + S + '" height="' + S + '" viewBox="0 0 ' + S + ' ' + S + '" style="display:block; overflow:visible; pointer-events:none;">' +
			'<defs><radialGradient id="krpano-leaflet-radargrad" gradientUnits="userSpaceOnUse" cx="' + R + '" cy="' + R + '" r="' + R + '">' +
			'<stop class="c" offset="0" stop-color="#ffffff" stop-opacity="1"/><stop class="e" offset="1" stop-color="#ffffff" stop-opacity="0.15"/>' +
			'</radialGradient></defs>' +
			'<path d="" fill="url(#krpano-leaflet-radargrad)" style="pointer-events:all;"/></svg>';
	}

	function updateradar()
	{
		if (!map || !plugin) return;

		readradarcfg();

		var spot = activespotname ? spots[activespotname] : null;

		if (!spot || !radarcfg.visible)
		{
			if (radarmarker) { map.removeLayer(radarmarker); radarmarker = null; radarkey = ""; }
			radarspot = null;
			return;
		}

		radarspot = spot;

		if (!radarmarker || radarsize !== radarcfg.size)
		{
			if (radarmarker) map.removeLayer(radarmarker);

			radarsize = radarcfg.size;
			radarmarker = L.marker([spot.lat, spot.lng], {
				icon: L.divIcon({className: "krpano-leaflet-radar", html: makeradarhtml(radarsize), iconSize: [radarsize, radarsize], iconAnchor: [radarsize / 2, radarsize / 2]}),
				interactive: false,
				keyboard: false,
				zIndexOffset: -500
			}).addTo(map);

			bindradardrag(radarmarker.getElement().querySelector("path"));
			trace(1, "radar on '" + spot.name + "' heading=" + spot.heading + " " + radarsig);
		}
		else
		{
			radarmarker.setLatLng([spot.lat, spot.lng]);
		}

		radarkey = "";		// force a redraw
		drawradar();
	}

	function drawradar()
	{
		if (!radarmarker || !radarspot || !plugin) return;

		var el = radarmarker.getElement();
		var path = el ? el.querySelector("path") : null;
		if (!path) return;

		var hl = parseFloat(krpano.get("view.hlookat"));
		var hf = parseFloat(krpano.get("view.hfov"));
		if (isNaN(hl)) hl = 0;
		if (isNaN(hf) || hf <= 0) hf = 90;
		hf = Math.min(hf, 350);

		var bearing = radarspot.heading + hl + radarcfg.headingoffset;		// compass direction in degrees, clockwise from north

		var key = bearing.toFixed(2) + "|" + hf.toFixed(2) + "|" + radarsig;
		if (key === radarkey) return;
		radarkey = key;

		var S = radarsize, R = S / 2;
		var a1 = (bearing - hf / 2) * Math.PI / 180;
		var a2 = (bearing + hf / 2) * Math.PI / 180;

		function f(n){ return n.toFixed(2); }

		path.setAttribute("d", "M" + f(R) + "," + f(R) +
			" L" + f(R + R * Math.sin(a1)) + "," + f(R - R * Math.cos(a1)) +
			" A" + f(R) + "," + f(R) + " 0 " + (hf > 180 ? 1 : 0) + " 1 " + f(R + R * Math.sin(a2)) + "," + f(R - R * Math.cos(a2)) + " Z");

		path.setAttribute("opacity", radarcfg.alpha);
		path.setAttribute("stroke", radarcfg.linecolor);
		path.setAttribute("stroke-opacity", radarcfg.linealpha);
		path.setAttribute("stroke-width", radarcfg.linewidth);
		path.style.cursor = radarcfg.dragable ? "grab" : "";

		var stops = el.querySelectorAll("stop");
		if (stops.length === 2)
		{
			stops[0].setAttribute("stop-color", radarcfg.fillcolor);
			stops[0].setAttribute("stop-opacity", radarcfg.fillalpha);
			stops[1].setAttribute("stop-color", radarcfg.fillcolor);
			stops[1].setAttribute("stop-opacity", radarcfg.fillalpha * 0.15);
		}
	}

	// dragging the cone turns the view of the panorama (like the radar of the google maps plugin)
	function bindradardrag(path)
	{
		if (!path) return;

		function point(e)
		{
			var t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
			return {x: t.clientX, y: t.clientY};
		}

		function turn(e)
		{
			var el = radarmarker ? radarmarker.getElement() : null;
			if (!el || !radarspot) return;

			var rc = el.getBoundingClientRect();
			var p = point(e);
			var dx = p.x - (rc.left + rc.width / 2);
			var dy = p.y - (rc.top + rc.height / 2);
			if (dx === 0 && dy === 0) return;

			var bearing = Math.atan2(dx, -dy) * 180 / Math.PI;
			var h = bearing - radarspot.heading - radarcfg.headingoffset;
			h = (((h + 180) % 360) + 360) % 360 - 180;

			krpano.set("view.hlookat", h);
			drawradar();
		}

		function down(e)
		{
			if (!radarcfg.dragable) return;

			e.stopPropagation();		// no map dragging
			if (e.cancelable) e.preventDefault();

			var wasauto = false;
			try { wasauto = tob(krpano.get("autorotate.enabled")); if (wasauto) krpano.set("autorotate.enabled", false); } catch (err) {}

			function move(ev){ if (ev.cancelable) ev.preventDefault(); turn(ev); }
			function up()
			{
				document.removeEventListener("mousemove", move, false);
				document.removeEventListener("mouseup", up, false);
				document.removeEventListener("touchmove", move, false);
				document.removeEventListener("touchend", up, false);
				document.removeEventListener("touchcancel", up, false);
				try { if (wasauto && krpano) krpano.set("autorotate.enabled", true); } catch (err) {}
			}

			document.addEventListener("mousemove", move, false);
			document.addEventListener("mouseup", up, false);
			document.addEventListener("touchmove", move, {passive: false});
			document.addEventListener("touchend", up, false);
			document.addEventListener("touchcancel", up, false);

			turn(e);
		}

		path.addEventListener("mousedown", down, false);
		path.addEventListener("touchstart", down, {passive: false});
		path.addEventListener("pointerdown", function(e){ e.stopPropagation(); }, false);
		path.addEventListener("click", function(e){ e.stopPropagation(); }, false);
	}

	// keeps the cone in sync with the view of the panorama (and picks up changed <radar> settings)
	function startradarloop()
	{
		if (radarloop) return;
		radarloop = true;

		function tick()
		{
			if (!plugin || !map) { radarloop = false; return; }

			var now = Date.now();
			if (now - radarcfgtime > 1000)
			{
				radarcfgtime = now;
				var before = radarsig;
				readradarcfg();
				if (radarsig !== before) updateradar();
			}

			if (radarmarker)
			{
				drawradar();
				if (window.requestAnimationFrame) window.requestAnimationFrame(tick); else setTimeout(tick, 50);
			}
			else
			{
				setTimeout(tick, 500);		// no radar right now - just wait for it to be switched on
			}
		}

		tick();
	}


	// ---------------------------------------------------------------- links to other tours

	// <maplink name="barbora" title="Banská štôlňa Barbora" lat="48.88" lng="20.81" url="https://.../tour.html" target="_blank" />
	// nodes in the xml: an extra pin on the map that opens another tour or page (it is not a scene of this tour).
	// optional: icon="image.png" (default is an orange pin), target="_self" to open it in the same window
	var maplinkpts = [];
	var maplinkitems = [];

	var LINKPIN = "data:image/svg+xml;utf8," + encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">' +
		'<path fill="#FF9933" stroke="#AA5500" stroke-width="1" d="M 16,2.5 C 11,2.5 6.5,6 6.5,11 6.5,15 9,18 16,28 23,18 25.5,15 25.5,11 25.5,6 21,2.5 16,2.5 Z"/>' +
		'<circle cx="16" cy="11" r="4" fill="#FFFFFF"/></svg>');

	function labelmaplink(item)
	{
		var mode = ("" + plugin.spotlabels).toLowerCase();

		item.marker.unbindTooltip();
		if (!item.title || mode === "none" || mode === "false") return;

		item.marker.bindTooltip(esc(item.title) + " &#8599;", {
			permanent: (mode === "always" || mode === "true"),
			direction: "bottom",
			offset: [0, 6],
			opacity: 1,
			className: "krpano-leaflet-label"
		});
	}

	function addmaplinks()
	{
		if (!map) return;

		var cnt = parseInt(krpano.get("maplink.count"), 10);
		var single = false;
		if (isNaN(cnt)) { single = isset(krpano.get("maplink.url")); cnt = single ? 1 : 0; }

		for (var i = 0; i < cnt; i++)
		{
			(function(prefix)
			{
				function g(a){ var v = krpano.get(prefix + a); return isset(v) ? "" + v : null; }

				var lat = parseFloat(g("lat")), lng = parseFloat(g("lng")), url = g("url");
				if (isNaN(lat) || isNaN(lng) || !url) { trace(2, "maplink needs lat, lng and url: " + prefix); return; }

				var title = g("title") || g("name") || "";
				var target = g("target") || "_blank";
				var iconurl = g("icon");

				var tf = iconurl ? "translate(-50%,-100%)" : "translate(-50%,-87.5%)";
				var html = '<img src="' + (iconurl || LINKPIN).replace(/"/g, "&quot;") + '" draggable="false" ' +
					'style="position:absolute; left:0; top:0; max-width:none; transform-origin:0 0; transform:' + tf + '; -webkit-user-select:none; user-select:none;">';

				var marker = L.marker([lat, lng], {
					icon: L.divIcon({className: "krpano-leaflet-maplink", html: html, iconSize: [0, 0], iconAnchor: [0, 0]}),
					keyboard: false
				}).addTo(map);

				reg(marker, function()
				{
					var win = window.open(url, target);
					if (win && target === "_blank") { try { win.opener = null; } catch (e) {} }
				});

				var item = {marker: marker, title: title};
				maplinkitems.push(item);
				maplinkpts.push([lat, lng]);
				labelmaplink(item);

				trace(1, "maplink '" + title + "' at " + lat + "," + lng + " -> " + url + " (" + target + ")");
			})(single ? "maplink." : "maplink[" + i + "].");
		}
	}


	// ---------------------------------------------------------------- spot styles / icons

	// read the <spotstyle name="..."> sub-node from the xml (same as in the googlemaps plugin)
	function getstyle(stylename)
	{
		var key = stylename || "DEFAULT";
		var base = plugin.getfullpath ? plugin.getfullpath() : ("layer[" + plugin.name + "]");

		function g(attr)
		{
			var v = null;
			try { v = krpano.get(base + ".spotstyle[" + key + "]." + attr); } catch (e) {}
			return (v === null || v === undefined || v === "null" || v === "") ? null : v;
		}

		var st = {
			url: g("url"),
			activeurl: g("activeurl"),
			edge: g("edge"),
			x: num(g("x"), 0),
			y: num(g("y"), 0),
			scale: num(g("scale"), 1)
		};

		if (!st.url && ("" + key).toLowerCase() !== "default")
			return getstyle("DEFAULT");

		return st;
	}

	function makeicon(spot)
	{
		var st = getstyle(spot.spotstyle);
		var url = (spot.active && st.activeurl) ? st.activeurl : st.url;
		var edge = parseedge(st.edge);

		if (!url)
		{
			url = PIN;
			edge = [0.5, 0.875];
		}

		// image anchored at the spot position by 'edge', shifted by -x/-y (like krpanomaps), scaled by 'scale'
		var tf = "translate(" + (-st.x) + "px," + (-st.y) + "px) scale(" + st.scale + ") translate(" + (-edge[0] * 100) + "%," + (-edge[1] * 100) + "%)";

		var html = '<img src="' + ("" + url).replace(/"/g, "&quot;") + '" draggable="false" ' +
			'style="position:absolute; left:0; top:0; max-width:none; transform-origin:0 0; transform:' + tf + '; ' +
			'-webkit-user-select:none; user-select:none;">';

		return L.divIcon({className: "krpano-leaflet-spot", html: html, iconSize: [0, 0], iconAnchor: [0, 0]});
	}


	// ---------------------------------------------------------------- spots

	// the text next to the spot pin (the scene title)
	function updatelabel(spot)
	{
		var marker = spot.marker;
		if (!marker) return;

		var mode = ("" + plugin.spotlabels).toLowerCase();

		marker.unbindTooltip();

		if (!spot.title || mode === "none" || mode === "false") return;

		marker.bindTooltip(esc(spot.title), {
			permanent: (mode === "always" || mode === "true"),
			direction: "bottom",
			offset: [0, 6],
			opacity: 1,
			className: "krpano-leaflet-label"
		});
	}

	// ---- touch fallback: on some mobile browsers krpano swallows the synthesized 'click' ----
	var tapitems = [];

	function reg(marker, fn)
	{
		var item = {marker: marker, last: 0};
		item.fire = function()
		{
			var t = new Date().getTime();
			if (t - item.last < 600) return;	// click + tap both arrived
			item.last = t;
			fn();
		};
		tapitems.push(item);
		marker.on("click", item.fire);
		return item;
	}

	function bindtaps()
	{
		var sx = 0, sy = 0, st = 0, el = null;

		// no long-press image menu / selection on the pins
		mapdiv.addEventListener("contextmenu", function(e){ e.preventDefault(); }, false);
		var nostyle = document.createElement("style");
		nostyle.appendChild(document.createTextNode(".leaflet-container, .leaflet-container *{-webkit-touch-callout:none !important; -webkit-user-select:none; user-select:none; -webkit-tap-highlight-color:transparent;}"));
		document.getElementsByTagName("head")[0].appendChild(nostyle);

		function pt(e){ return (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]) || e; }
		function markerat(t)
		{
			var n = document.elementFromPoint(t.clientX, t.clientY);
			return n && n.closest ? n.closest(".leaflet-marker-icon") : null;
		}
		function down(e)
		{
			var t = pt(e); sx = t.clientX; sy = t.clientY; st = new Date().getTime();
			el = markerat(t);
		}
		function up(e)
		{
			var t = pt(e), e2 = el; el = null;
			if (!e2) return;
			if (Math.abs(t.clientX - sx) > 14 || Math.abs(t.clientY - sy) > 14 || new Date().getTime() - st > 800) return;
			for (var i = 0; i < tapitems.length; i++)
			{
				var m = tapitems[i].marker;
				if (m._map && m.getElement && m.getElement() === e2) { tapitems[i].fire(); return; }
			}
		}
		// window + capture: runs before krpano can swallow the event
		window.addEventListener("touchstart", down, {passive: true, capture: true});
		window.addEventListener("touchend", up, {passive: true, capture: true});
		window.addEventListener("pointerdown", function(e){ if (e.pointerType === "touch") down(e); }, true);
		window.addEventListener("pointerup", function(e){ if (e.pointerType === "touch") up(e); }, true);
	}

	function syncspot(spot)
	{
		if (!map) return;

		if (!spot.marker)
		{
			spot.marker = L.marker([spot.lat, spot.lng], {
				icon: makeicon(spot),
				keyboard: false,
				zIndexOffset: spot.active ? 1000 : 0
			}).addTo(map);

			reg(spot.marker, function(){ if (spot.jsclick) spot.jsclick(); else callkr(spot.onclick); });
			spot.marker.on("mouseover", function(){ spot.hovering = true;  callkr(spot.onover); callkr(spot.onhover); });
			spot.marker.on("mouseout",  function(){ spot.hovering = false; callkr(spot.onout); });
		}
		else
		{
			spot.marker.setLatLng([spot.lat, spot.lng]);
			spot.marker.setIcon(makeicon(spot));
			spot.marker.setZIndexOffset(spot.active ? 1000 : 0);
		}

		updatelabel(spot);
	}

	function addspotinternal(name, lat, lng, heading, stylename, active, onclick, onhover, onover, onout)
	{
		name = ("" + name).toLowerCase();
		trace(1, "addspot " + name + " lat=" + lat + " lng=" + lng);

		var spot = spots[name];
		if (!spot) spot = spots[name] = {name: name, active: false, hovering: false, marker: null};

		// the skin names the spots 'spot<sceneindex>' - use the title of that scene as label
		var m = /^spot(\d+)$/.exec(name);
		var title = m ? krpano.get("scene[" + m[1] + "].title") : null;
		spot.title = isset(title) ? "" + title : (spot.title || null);

		spot.lat = num(lat, 0);
		spot.lng = num(lng, 0);
		spot.heading = num(heading, 0);
		spot.spotstyle = stylename || "DEFAULT";
		spot.onclick = onclick;
		spot.onhover = onhover;
		spot.onover = onover;
		spot.onout = onout;

		syncspot(spot);

		if (name === activespotname) updateradar();		// the active spot was moved

		if (tob(active)) activatespot(name);

		return spot;
	}

	function addspot(name, lat, lng, heading, active, onclick, onhover, onover, onout)
	{
		return addspotinternal(name, lat, lng, heading, null, active, onclick, onhover, onover, onout);
	}

	function addstylespot(name, lat, lng, heading, spotstylename, active, onclick, onhover, onover, onout)
	{
		return addspotinternal(name, lat, lng, heading, spotstylename, active, onclick, onhover, onover, onout);
	}

	function activatespot(name)
	{
		name = ("" + name).toLowerCase();
		activespotname = name;

		for (var n in spots)
		{
			var spot = spots[n];
			var isactive = (n === name);
			if (spot.active !== isactive)
			{
				spot.active = isactive;
				syncspot(spot);
			}
		}

		updateradar();
	}

	function pantospot(name, zoom)
	{
		var spot = spots[("" + name).toLowerCase()];
		if (!map || !spot) return;

		if (zoom !== undefined && zoom !== null && !isNaN(parseFloat(zoom)))
			map.setView([spot.lat, spot.lng], num(zoom, map.getZoom()), {animate: true});
		else
			map.panTo([spot.lat, spot.lng], {animate: true});
	}

	function zoomtospotsextent()
	{
		if (!map) { pendingfit = true; return; }

		var size = map.getSize();
		if (size.x < 2 || size.y < 2) { pendingfit = true; return; }	// not laid out yet - retry on resize
		pendingfit = false;

		var pts = [];
		for (var n in spots) pts.push([spots[n].lat, spots[n].lng]);
		for (var j = 0; j < maplinkpts.length; j++) pts.push(maplinkpts[j]);
		if (pts.length === 0) return;

		if (pts.length === 1)
			map.setView(pts[0], Math.max(map.getZoom(), 14), {animate: false});
		else
			map.fitBounds(L.latLngBounds(pts), {padding: [30, 30], maxZoom: 19, animate: false});
	}

	function removespot(name)
	{
		name = ("" + name).toLowerCase();
		var spot = spots[name];
		if (spot)
		{
			if (spot.marker && map) map.removeLayer(spot.marker);
			delete spots[name];
			if (activespotname === name) { activespotname = null; updateradar(); }
		}
	}

	function removeallspots()
	{
		for (var n in spots) removespot(n);
	}

	function setcenter(lat, lng, zoom)
	{
		if (!map) return;
		var z = (zoom !== undefined && zoom !== null && !isNaN(parseFloat(zoom))) ? parseFloat(zoom) : map.getZoom();
		map.setView([num(lat, 0), num(lng, 0)], z, {animate: false});
	}

	function setzoom(zoom)
	{
		if (map) map.setZoom(num(zoom, map.getZoom()));
	}

	function setmaptype(maptype)
	{
		plugin.maptype = maptype;		// triggers the attribute setter => settiles()
	}
}
