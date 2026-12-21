'use client';

import { useCallback, useEffect, useRef } from 'react';
import L from 'leaflet';
import { LocateFixed } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface MapPlace {
  id: string;
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  summary?: string | null;
  price_level?: string | null;
  tags?: string[] | null;
  google_maps_url?: string | null;
}

interface FoodieMapProps {
  places: MapPlace[];
  selectedPlaceId?: string | null;
  onSelectPlace?: (place: MapPlace) => void;
  userLocation?: { lat: number; lng: number } | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createPlaceIcon(isSelected: boolean): L.DivIcon {
  const markerClasses = isSelected
    ? 'bg-primary ring-4 ring-primary/30 scale-110'
    : 'bg-amber-500 hover:bg-primary';

  return L.divIcon({
    className: 'custom-foodie-pin',
    html: `
      <div class="cursor-pointer transition-transform duration-200 hover:scale-110 flex items-center justify-center">
        <div class="${markerClasses} text-white font-bold text-xs size-8 rounded-full flex items-center justify-center shadow-lg border-2 border-white">
          📍
        </div>
      </div>
    `,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  });
}

export default function FoodieMap({
  places,
  selectedPlaceId,
  onSelectPlace,
  userLocation,
}: FoodieMapProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersGroupRef = useRef<L.FeatureGroup | null>(null);
  const markersByIdRef = useRef<Map<string, L.Marker>>(new Map());
  const onSelectPlaceRef = useRef(onSelectPlace);
  const selectedIdRef = useRef<string | null | undefined>(selectedPlaceId);
  const needsInitialFitRef = useRef(true);

  useEffect(() => {
    onSelectPlaceRef.current = onSelectPlace;
  }, [onSelectPlace]);

  useEffect(() => {
    selectedIdRef.current = selectedPlaceId;
  }, [selectedPlaceId]);

  const fitMapToMarkers = useCallback(() => {
    const map = mapInstanceRef.current;
    const markersGroup = markersGroupRef.current;
    const container = mapContainerRef.current;
    if (!map || !markersGroup || !container) return;
    if (container.clientWidth === 0 || container.clientHeight === 0) {
      needsInitialFitRef.current = true;
      return;
    }

    const layers = markersGroup.getLayers();
    if (layers.length === 0) return;

    if (layers.length === 1) {
      const layer = layers[0];
      if (layer instanceof L.Marker) {
        map.setView(layer.getLatLng(), 15, { animate: false });
      }
    } else {
      map.fitBounds(markersGroup.getBounds().pad(0.16), { maxZoom: 15, animate: false });
    }
    needsInitialFitRef.current = false;
  }, []);

  // Initialize Map & watch container visibility/resizes (crucial for mobile list <-> map toggle)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapInstanceRef.current) return;

    const initialLat = places[0]?.latitude || 15.2993;
    const initialLng = places[0]?.longitude || 74.124;

    const map = L.map(container, {
      center: [initialLat, initialLng],
      zoom: 12,
      zoomControl: true,
      attributionControl: false,
    });

    // OpenStreetMap Standard Tiles (100% Free & Open-Source)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);

    markersGroupRef.current = L.featureGroup().addTo(map);
    mapInstanceRef.current = map;

    let wasHidden = container.clientWidth === 0 || container.clientHeight === 0;

    const handleResize = () => {
      const isVisible = container.clientWidth > 0 && container.clientHeight > 0;
      if (!isVisible) {
        wasHidden = true;
        return;
      }

      map.invalidateSize({ animate: false });
      if (wasHidden || needsInitialFitRef.current) {
        wasHidden = false;
        requestAnimationFrame(() => {
          map.invalidateSize({ animate: false });
          fitMapToMarkers();
        });
      }
    };

    const observer = new ResizeObserver(handleResize);
    observer.observe(container);
    window.addEventListener('resize', handleResize);

    // Ensure initial sizing after mount
    requestAnimationFrame(handleResize);
    const markersMap = markersByIdRef.current;

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', handleResize);
      map.remove();
      mapInstanceRef.current = null;
      markersGroupRef.current = null;
      markersMap.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitMapToMarkers]);

  // Rebuild Markers only when places or userLocation changes
  useEffect(() => {
    const map = mapInstanceRef.current;
    const markersGroup = markersGroupRef.current;
    if (!map || !markersGroup) return;

    markersGroup.clearLayers();
    markersByIdRef.current.clear();

    if (userLocation) {
      const userIcon = L.divIcon({
        className: 'user-location-marker',
        html: `
          <div class="relative flex items-center justify-center">
            <span class="animate-ping absolute inline-flex h-6 w-6 rounded-full bg-blue-400 opacity-75"></span>
            <span class="relative inline-flex rounded-full h-4 w-4 bg-blue-600 border-2 border-white shadow-md"></span>
          </div>
        `,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });

      L.marker([userLocation.lat, userLocation.lng], { icon: userIcon })
        .bindPopup('<b>You are here</b>')
        .addTo(markersGroup);
    }

    places.forEach((place) => {
      const isSelected = place.id === selectedIdRef.current;
      const marker = L.marker([place.latitude, place.longitude], {
        icon: createPlaceIcon(isSelected),
        zIndexOffset: isSelected ? 500 : 0,
      });

      const safeName = escapeHtml(place.name);
      const safeAddress = escapeHtml(place.address || 'Address not listed');
      const safeSummary = place.summary ? escapeHtml(place.summary.slice(0, 90)) : '';
      const safeUrl = place.google_maps_url ? escapeHtml(place.google_maps_url) : '';

      const popupContent = `
        <div style="min-width: 185px; padding: 2px;">
          <h4 style="margin: 0 0 3px 0; font-size: 13px; font-weight: 700;">${safeName}</h4>
          <p style="margin: 0 0 6px 0; font-size: 11px; opacity: 0.72;">${safeAddress}</p>
          ${safeSummary ? `<p style="margin: 0 0 6px 0; font-size: 11px; line-height: 1.35;">${safeSummary}...</p>` : ''}
          ${safeUrl ? `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; font-size: 11px; color: #c2410c; font-weight: 600; text-decoration: underline;">Open in Google Maps ↗</a>` : ''}
        </div>
      `;

      marker.bindPopup(popupContent);

      marker.on('click', () => {
        // On mobile, the bottom Drawer shows full details so avoid popup overlapping it
        if (window.innerWidth < 1024) {
          marker.closePopup();
        }
        onSelectPlaceRef.current?.(place);
      });

      marker.addTo(markersGroup);
      markersByIdRef.current.set(place.id, marker);
    });

    fitMapToMarkers();
  }, [places, userLocation, fitMapToMarkers]);

  // Update active marker highlight and gently pan without resetting user zoom
  useEffect(() => {
    const map = mapInstanceRef.current;
    const container = mapContainerRef.current;
    if (!map || !container) return;

    markersByIdRef.current.forEach((marker, id) => {
      const isSelected = id === selectedPlaceId;
      marker.setIcon(createPlaceIcon(isSelected));
      marker.setZIndexOffset(isSelected ? 500 : 0);

      if (isSelected && container.clientWidth > 0 && container.clientHeight > 0) {
        map.panTo(marker.getLatLng(), { animate: true });
      }
    });
  }, [selectedPlaceId]);

  return (
    <div className="relative isolate z-0 w-full h-full min-h-[380px] rounded-xl overflow-hidden border border-border bg-muted shadow-sm">
      <div ref={mapContainerRef} className="w-full h-full min-h-[380px]" />

      {places.length > 0 && (
        <Button
          type="button"
          size="xs"
          variant="secondary"
          onClick={fitMapToMarkers}
          className="absolute top-2.5 right-2.5 z-[450] bg-card/95 backdrop-blur-sm border border-border shadow-md text-[11px] gap-1"
        >
          <LocateFixed className="size-3.5 text-primary" />
          <span>Fit All</span>
        </Button>
      )}
    </div>
  );
}
