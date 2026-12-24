import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { haversineKm } from "@/lib/geomath";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** @deprecated Import haversineKm from @/lib/geomath directly. */
export function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number) {
  return haversineKm(lat1, lon1, lat2, lon2);
}

export function getWeatherIcon(icon?: string) {
  if (!icon) return "CloudSun";
  
  // If it's a URL (legacy or from other sources), extract the filename
  if (icon.includes('/') || icon.includes('.')) {
    const iconMap: { [key: string]: string } = {
      "113.png": "Sun", // Sunny
      "116.png": "CloudSun", // Partly cloudy
      "119.png": "Cloudy", // Cloudy
      "122.png": "Cloudy", // Overcast
      "176.png": "CloudRain", // Patchy rain possible
      "266.png": "CloudDrizzle", // Light drizzle
      "302.png": "CloudRain", // Moderate rain
      "308.png": "CloudRain", // Heavy rain
      "338.png": "CloudSnow", // Heavy snow
      "353.png": "CloudDrizzle", // Light shower
    };
    const iconName = icon.split('/').pop() || "";
    return iconMap[iconName] || "CloudSun";
  }

  // Otherwise assume it's already a Lucide icon name
  return icon;
}

// Wind rules (direction, speed, cross, gust ceiling, overall verdict) live in shared/windStatus.ts
// so the server (home "Next Flyable" card) uses the same code as the weather cards.
export { parseWindSpeed, getIdealDirections, computeGustCeiling, getWindStatus } from "../../shared/windStatus";
