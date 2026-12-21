'use client';

import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Search, MapPin } from 'lucide-react';

interface MapPinPickerProps {
  initialLat?: number;
  initialLng?: number;
  onPickCoordinates: (lat: number, lng: number, addressSuggestion?: string) => void;
}

export default function MapPinPicker({
  initialLat = 28.6139,
  initialLng = 77.2090,
  onPickCoordinates,
}: MapPinPickerProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const onPickRef = useRef(onPickCoordinates);

  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [currentCoords, setCurrentCoords] = useState<{ lat: number; lng: number }>({
    lat: initialLat,
    lng: initialLng,
  });

  useEffect(() => {
    onPickRef.current = onPickCoordinates;
  }, [onPickCoordinates]);

  // Initialize picker map once (avoid destroying map on parent input re-renders)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapInstanceRef.current) return;

    const map = L.map(container, {
      center: [initialLat, initialLng],
      zoom: 14,
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);

    const pinIcon = L.divIcon({
      className: 'picker-pin',
      html: `
        <div class="cursor-grab size-8 bg-primary rounded-full border-2 border-white shadow-xl flex items-center justify-center text-white text-base">
          📍
        </div>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 32],
    });

    const marker = L.marker([initialLat, initialLng], {
      icon: pinIcon,
      draggable: true,
    }).addTo(map);

    markerRef.current = marker;
    mapInstanceRef.current = map;

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      setCurrentCoords({ lat: pos.lat, lng: pos.lng });
      onPickRef.current(pos.lat, pos.lng);
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng;
      marker.setLatLng([lat, lng]);
      setCurrentCoords({ lat, lng });
      onPickRef.current(lat, lng);
    });

    const observer = new ResizeObserver(() => {
      if (container.clientWidth > 0 && container.clientHeight > 0) {
        map.invalidateSize({ animate: false });
      }
    });
    observer.observe(container);
    requestAnimationFrame(() => map.invalidateSize({ animate: false }));

    return () => {
      observer.disconnect();
      map.remove();
      mapInstanceRef.current = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync pin when parent coordinates update (e.g. from Google Maps URL auto-detection)
  useEffect(() => {
    const map = mapInstanceRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;

    const current = marker.getLatLng();
    if (Math.abs(current.lat - initialLat) > 0.00001 || Math.abs(current.lng - initialLng) > 0.00001) {
      marker.setLatLng([initialLat, initialLng]);
      map.setView([initialLat, initialLng], 16, { animate: true });
      setCurrentCoords({ lat: initialLat, lng: initialLng });
    }
  }, [initialLat, initialLng]);

  // Free Nominatim Geocoding (uses non-form controls so it never submits parent modal forms)
  const handleAddressSearch = async () => {
    if (!searchQuery.trim()) return;

    setIsSearching(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(searchQuery)}`
      );
      const data = await res.json();
      if (data && data.length > 0) {
        const first = data[0];
        const lat = parseFloat(first.lat);
        const lon = parseFloat(first.lon);

        if (mapInstanceRef.current && markerRef.current) {
          mapInstanceRef.current.setView([lat, lon], 16);
          markerRef.current.setLatLng([lat, lon]);
          setCurrentCoords({ lat, lng: lon });
          onPickRef.current(lat, lon, first.display_name);
        }
      }
    } catch (err: unknown) {
      console.error('Nominatim search failed:', err);
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 w-full">
      <div className="flex gap-2" role="search">
        <Input
          placeholder="Search street, area, or city (e.g. Panjim, Goa)..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAddressSearch();
            }
          }}
          className="text-sm"
        />
        <Button type="button" variant="secondary" size="sm" disabled={isSearching} onClick={handleAddressSearch}>
          <Search data-icon="inline-start" />
          {isSearching ? 'Searching...' : 'Locate'}
        </Button>
      </div>

      <div className="relative isolate z-0 w-full h-[260px] rounded-lg overflow-hidden border border-border bg-muted">
        <div ref={mapContainerRef} className="w-full h-full" />
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
        <span className="flex items-center gap-1">
          <MapPin className="size-3 text-primary" /> Tap or drag the pin to set spot coordinates.
        </span>
        <span className="font-mono bg-muted px-2 py-0.5 rounded">
          {currentCoords.lat.toFixed(4)}, {currentCoords.lng.toFixed(4)}
        </span>
      </div>
    </div>
  );
}
