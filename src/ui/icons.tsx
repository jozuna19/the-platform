const PATHS: Record<string, string> = {
  today: "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 11.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6M21 3l-6 6",
  train: "M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11",
  run: "M13.5 5.5a1.6 1.6 0 1 0 0-.01M7 21l3-5 3 2 1.5 3.5M10 16l1.5-6 4 2.500 3 .5M6 12.500l2-3.500 3.500-.500",
  fuel: "M12 3c3 4 6 6.800 6 10.500a6 6 0 0 1-12 0C6 9.800 9 7 12 3zM9.500 14a2.500 2.500 0 0 0 2.500 2.500",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  x: "M6 6l12 12M18 6L6 18",
  check: "M5 12.500l4.500 4.500L19 7.500",
  left: "M15 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  chat: "M4 5h16v11H9l-5 4zM8.500 10.500h7",
  gear: "M12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5M19 12l2-1.500-2-3.500-2.400 1-1.600-1L14.500 4h-5L9 7l-1.600 1L5 7l-2 3.500L5 12l-2 1.500 2 3.500 2.400-1 1.600 1 .500 3h5l.500-3 1.600-1 2.400 1 2-3.500z",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2.500M12 19.500V22M2 12h2.500M19.500 12H22M4.900 4.900l1.800 1.800M17.300 17.300l1.800 1.800M19.100 4.900l-1.800 1.800M6.700 17.300l-1.800 1.800",
  moon: "M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500z",
  mic: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4",
  send: "M4 12l16-8-6 16-3-6z",
  trash: "M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13",
  undo: "M9 7L4 12l5 5M4 12h10a6 6 0 0 1 0 12",
  timer: "M12 7a7 7 0 1 0 0 14 7 7 0 0 0 0-14M12 10.500V14l2.500 1.500M9.500 3h5",
  calendar: "M5 6h14v14H5zM5 10h14M9 3v4M15 3v4",
  refresh: "M20 11a8 8 0 0 0-14-4.500L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4.500l2-2.500M20 20v-5h-5",
  weight: "M5 8h14l-1.500 12h-11zM9 8a3 3 0 0 1 6 0M12 12l1.500-1.500",
  spark: "M12 3l1.800 6.200L20 11l-6.200 1.800L12 19l-1.800-6.200L4 11l6.200-1.800z",
  flag: "M6 21V4M6 5h11l-2.500 3.500L17 12H6",
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, stroke = 1.7 }: { name: IconName; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
