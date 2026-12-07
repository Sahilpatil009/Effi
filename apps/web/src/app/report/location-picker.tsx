"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";

export type PickedLocation = { latitude: number; longitude: number };
type Props = { value: PickedLocation | null; onChange: (location: PickedLocation) => void };
type Point = { x: number; y: number };
const TILE = 256;
const PUNE: PickedLocation = { latitude: 18.5204, longitude: 73.8567 };

function toWorld(point: PickedLocation, zoom: number): Point {
  const scale = TILE * 2 ** zoom;
  const latitude = Math.max(-85.0511, Math.min(85.0511, point.latitude)) * Math.PI / 180;
  return { x: (point.longitude + 180) / 360 * scale, y: (1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2 * scale };
}

function fromWorld(point: Point, zoom: number): PickedLocation {
  const scale = TILE * 2 ** zoom;
  const longitude = point.x / scale * 360 - 180;
  const n = Math.PI - 2 * Math.PI * point.y / scale;
  const latitude = Math.atan(Math.sinh(n)) * 180 / Math.PI;
  return { latitude, longitude };
}

function wrapTileX(x: number, count: number) { return ((x % count) + count) % count; }

export default function LocationPicker({ value, onChange }: Props) {
  const mapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number; center: Point; moved: boolean } | null>(null);
  const centerRef = useRef<PickedLocation>(value ?? PUNE);
  const [center, setCenter] = useState<PickedLocation>(value ?? PUNE);
  const [zoom, setZoom] = useState(13);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!value) return;
    centerRef.current = value;
    setCenter(value);
  }, [value]);

  const layout = useMemo(() => {
    const world = toWorld(center, zoom);
    const left = world.x - size.width / 2;
    const top = world.y - size.height / 2;
    const firstX = Math.floor(left / TILE), firstY = Math.floor(top / TILE);
    const lastX = Math.floor((left + size.width) / TILE), lastY = Math.floor((top + size.height) / TILE);
    const tiles: Array<{ key: string; src: string; left: number; top: number }> = [];
    const count = 2 ** zoom;
    for (let y = firstY; y <= lastY; y++) for (let x = firstX; x <= lastX; x++) {
      if (y < 0 || y >= count) continue;
      tiles.push({ key: `${zoom}/${x}/${y}`, src: `https://tile.openstreetmap.org/${zoom}/${wrapTileX(x, count)}/${y}.png`, left: x * TILE - left, top: y * TILE - top });
    }
    let pin: Point | null = null;
    if (value) {
      const selected = toWorld(value, zoom);
      const dx = selected.x - world.x;
      const wrappedDx = Math.abs(dx) > count * TILE / 2 ? dx - Math.sign(dx) * count * TILE : dx;
      pin = { x: wrappedDx + size.width / 2, y: selected.y - world.y + size.height / 2 };
    }
    return { tiles, pin };
  }, [center, size, value, zoom]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button")) return;
    const world = toWorld(centerRef.current, zoom);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, center: world, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    const next = fromWorld({ x: drag.center.x - dx, y: drag.center.y - dy }, zoom);
    centerRef.current = next;
    setCenter(next);
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.moved || !mapRef.current) return;
    const bounds = mapRef.current.getBoundingClientRect();
    const centerWorld = toWorld(centerRef.current, zoom);
    const chosen = fromWorld({ x: centerWorld.x - size.width / 2 + event.clientX - bounds.left, y: centerWorld.y - size.height / 2 + event.clientY - bounds.top }, zoom);
    onChange(chosen);
  }

  function changeZoom(delta: number) { setZoom((current) => Math.max(5, Math.min(19, current + delta))); }

  function onMapKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter") { onChange(centerRef.current); event.preventDefault(); return; }
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const world = toWorld(centerRef.current, zoom);
    const delta: Point = event.key === "ArrowLeft" ? { x: -80, y: 0 } : event.key === "ArrowRight" ? { x: 80, y: 0 } : event.key === "ArrowUp" ? { x: 0, y: -80 } : { x: 0, y: 80 };
    const next = fromWorld({ x: world.x + delta.x, y: world.y + delta.y }, zoom);
    centerRef.current = next;
    setCenter(next);
  }

  return <div className="location-map-wrap">
    <div ref={mapRef} className="location-map" role="application" aria-label="Interactive map. Click the issue location to place a pin, or drag the map to move it." tabIndex={0} onKeyDown={onMapKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
      {layout.tiles.map((tile) => <img key={tile.key} className="location-map-tile" src={tile.src} alt="" draggable={false} style={{ left: tile.left, top: tile.top }} />)}
      {layout.pin && <span className="location-map-pin" aria-label="Selected issue location" style={{ left: layout.pin.x, top: layout.pin.y }}><i /></span>}
      <div className="location-map-controls"><button type="button" aria-label="Zoom in" onClick={() => changeZoom(1)}>+</button><button type="button" aria-label="Zoom out" onClick={() => changeZoom(-1)}>−</button></div>
      <a className="location-map-attribution" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
    </div>
  </div>;
}
