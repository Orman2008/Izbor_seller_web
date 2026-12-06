// The buyer application's shared cartography and camera, rendered by MapLibre GL.
import {cameraTilt} from './izbor-camera.js';
let loading, styles, nextId = 0;
const darkTheme = () => document.documentElement.dataset.theme === 'dark' || document.documentElement.classList.contains('dark');
const lngLat = p => [Number(p[1]), Number(p[0])];
const latLng = p => [p.lat, p.lng];
export function pointBounds(points) {
  return [[Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1]))],
    [Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))]];
}
function asset(path) {
  const config = document.querySelector('script[src*="runtime-config.js"]');
  return new URL(`./shared/${path}`, config?.src || new URL(import.meta.url.includes('/shared/') ? '../' : './', import.meta.url));
}
export function loadIzborMaps() {
  return loading ??= Promise.all([
    globalThis.maplibregl ? Promise.resolve() : new Promise((resolve, reject) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet'; css.href = asset('vendor/maplibre/maplibre-gl.css');
      document.head.append(css);
      const script = document.createElement('script');
      script.src = asset('vendor/maplibre/maplibre-gl.js');
      const timer = setTimeout(() => { script.remove(); reject(new Error('Карта не загрузилась. Повторите попытку.')); }, 15000);
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = () => { clearTimeout(timer); script.remove(); reject(new Error('Карта не загрузилась. Проверьте интернет.')); };
      document.head.append(script);
    }),
    Promise.all(['izbor-map-style.json', 'izbor-map-style-dark.json'].map(file => fetch(asset(file)).then(r => {
      if (!r.ok) throw new Error('Не удалось загрузить карту');
      return r.json();
    }))).then(values => {
      const server = new URL(globalThis.IZBOR_CONFIG?.IZBOR_MAP_URL || 'https://izbor-map-preview-production.up.railway.app/');
      if (server.protocol !== 'https:') throw new Error('Карта требует HTTPS');
      styles = values.map(value => {
        const result = JSON.parse(JSON.stringify(value).replaceAll('https://izbor-map-preview-production.up.railway.app', server.origin));
        result.sprite = asset('map-assets/sprite-v4').href;
        return result;
      });
    }),
  ]).then(() => ({Map: IzborMap, Placemark: MapMarker, Polyline: RouteLine, Clusterer: MarkerGroup}))
    .catch(error => { loading = null; throw error; });
}
class IzborMap {
  constructor(element, options = {}) {
    this.dark = darkTheme();
    this.raw = new globalThis.maplibregl.Map({
      container: element, style: JSON.parse(JSON.stringify(styles[this.dark ? 1 : 0])),
      center: lngLat(options.center || [41.3111, 69.2797]),
      zoom: options.zoom ?? 13, minZoom: 3, maxZoom: 20,
      pitch: cameraTilt(options.zoom ?? 13), maxPitch: 60,
      attributionControl: true,
    });
    this.raw.addControl(new globalThis.maplibregl.NavigationControl({showCompass: false}));
    this.objects = new Set();
    let tilting = false;
    this.raw.on('zoom', event => {
      if (tilting || !event.originalEvent || !this.raw.setPitch) return;
      tilting = true;
      try { this.raw.setPitch(cameraTilt(this.raw.getZoom())); } finally { tilting = false; }
    });
    this.themeObserver = new MutationObserver(() => {
      const dark = darkTheme();
      if (this.dark === dark || this.destroyed) return;
      this.dark = dark;
      this.run(() => {
        const style = styles[dark ? 1 : 0];
        this.raw.setLight?.(style.light);
        for (const layer of style.layers) {
          if (!this.raw.getLayer(layer.id)) continue;
          for (const [key, value] of Object.entries(layer.paint || {})) this.raw.setPaintProperty(layer.id, key, value);
        }
      });
    });
    this.themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'class']});
    this.geoObjects = {
      add: object => { this.objects.add(object); object.addTo(this); },
      remove: object => { this.objects.delete(object); object?.remove(); },
      removeAll: () => { for (const object of this.objects) object.remove(); this.objects.clear(); },
    };
    this.events = {add: (name, callback) => this.raw.on(name === 'boundschange' ? 'moveend' : name,
      event => callback({get: key => key === 'coords' ? latLng(event.lngLat) : undefined}))};
    this.controls = {remove() {}};
  }
  run(action) {
    if (this.destroyed) return;
    if (this.raw.isStyleLoaded()) action();
    else this.raw.once('idle', () => { if (!this.destroyed) action(); });
  }
  setCenter(point, zoom, options = {}) {
    const targetZoom = zoom ?? this.raw.getZoom();
    this.raw.easeTo({center: lngLat(point), zoom: targetZoom, pitch: cameraTilt(targetZoom), duration: options.duration ?? 300});
  }
  setBounds(bounds, options = {}) {
    if (!bounds?.length) return;
    this.raw.fitBounds(bounds.map(lngLat), {padding: options.zoomMargin ?? 36, maxZoom: 17, pitch: 0, duration: options.duration ?? 300});
  }
  getBounds() { const b = this.raw.getBounds(); return [latLng(b.getSouthWest()), latLng(b.getNorthEast())]; }
  destroy() { this.destroyed = true; this.themeObserver.disconnect(); this.geoObjects.removeAll(); this.raw.remove(); }
}
class MapMarker {
  constructor(point, data = {}, options = {}) {
    this.point = point; this.data = data; this.listeners = {};
    const user = options.preset === 'user';
    let element;
    if (user) {
      element = document.createElement('div');
      element.style.cssText = 'width:20px;height:20px;border:3px solid white;border-radius:50%;background:#0b8fd1;box-shadow:0 0 0 9px #0b8fd12b';
    } else {
      element = document.createElement('button');
      element.type = 'button';
      element.setAttribute('aria-label', data.hintContent || 'Место на карте');
      element.style.cssText = 'width:48px;height:48px;border:0;padding:0;background:transparent;cursor:pointer';
      const icon = document.createElement('img');
      icon.src = asset('map-assets/store-pin.png'); icon.alt = ''; icon.width = 48; icon.height = 48;
      element.append(icon);
    }
    this.raw = new globalThis.maplibregl.Marker({color: '#0b8fd1', anchor: user ? 'center' : 'bottom', draggable: !!options.draggable, element}).setLngLat(lngLat(point));
    this.raw.getElement().title = data.hintContent || '';
    this.geometry = {setCoordinates: p => { this.point = p; this.raw.setLngLat(lngLat(p)); }, getCoordinates: () => latLng(this.raw.getLngLat())};
    this.events = {add: (name, listener) => {
      this.listeners[name] = listener;
      if (name === 'dragend') this.raw.on('dragend', listener);
      else this.raw.getElement().addEventListener(name, event => { event.stopPropagation(); listener(event); });
    }};
    this.properties = {set: (name, value) => { this.data[name] = value; }};
    this.balloon = {open: () => {
      const text = document.createElement('div');
      text.textContent = this.data.hintContent || this.data.balloonContent || '';
      new globalThis.maplibregl.Popup().setLngLat(this.raw.getLngLat()).setDOMContent(text).addTo(this.map.raw);
    }};
  }
  addTo(map) { this.map = map; this.raw.addTo(map.raw); }
  remove() { this.raw.remove(); this.map = null; }
}
class RouteLine {
  constructor(points, data = {}, options = {}) {
    this.points = points; this.options = options; this.id = `izbor-route-${++nextId}`;
    this.geometry = {getBounds: () => pointBounds(this.points)};
  }
  getBounds() { return pointBounds(this.points); }
  addTo(map) {
    this.map = map;
    map.run(() => {
      if (this.map !== map || map.raw.getSource(this.id)) return;
      map.raw.addSource(this.id, {type: 'geojson', maxzoom: 22, tolerance: 0,
        data: {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: this.points.map(lngLat)}}});
      map.raw.addLayer({id: this.id, type: 'line', source: this.id,
        layout: {'line-cap': 'round', 'line-join': 'round'},
        paint: {'line-color': this.options.strokeColor || '#0b8fd1', 'line-width': this.options.strokeWidth || 5}});
    });
  }
  remove() {
    if (this.map?.raw.getLayer(this.id)) this.map.raw.removeLayer(this.id);
    if (this.map?.raw.getSource(this.id)) this.map.raw.removeSource(this.id);
    this.map = null;
  }
}
class MarkerGroup {
  constructor() { this.markers = []; this.id = `izbor-shops-${++nextId}`; }
  add(marker) { this.markers.push(marker); }
  addTo(map) {
    this.map = map;
    map.run(() => {
      if (this.map !== map || map.raw.getSource(this.id)) return;
      map.raw.addSource(this.id, {type: 'geojson', cluster: true, clusterRadius: 45, clusterMaxZoom: 16,
        data: {type: 'FeatureCollection', features: this.markers.map((marker, index) => ({
          type: 'Feature', properties: {index, title: marker.data.hintContent || ''}, geometry: {type: 'Point', coordinates: lngLat(marker.point)},
        }))}});
      map.raw.addLayer({id: this.id, type: 'circle', source: this.id,
        paint: {'circle-radius': ['case', ['has', 'point_count'], 17, 8],
          'circle-color': '#0284c7', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2}});
      this.click = event => {
        const feature = event.features?.[0];
        if (!feature) return;
        if (feature.properties.cluster) map.raw.easeTo({center: feature.geometry.coordinates, zoom: Math.min(20, map.raw.getZoom() + 2)});
        else this.markers[feature.properties.index]?.listeners.click?.();
      };
      map.raw.on('click', this.id, this.click);
    });
  }
  remove() {
    if (this.click && this.map) this.map.raw.off('click', this.id, this.click);
    if (this.map?.raw.getLayer(this.id)) this.map.raw.removeLayer(this.id);
    if (this.map?.raw.getSource(this.id)) this.map.raw.removeSource(this.id);
    this.map = null;
  }
}
