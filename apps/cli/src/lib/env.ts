declare const __WORKOS_CLIENT_ID__: string;
declare const __CONVEX_URL__: string;

export const WORKOS_CLIENT_ID: string =
  typeof __WORKOS_CLIENT_ID__ !== "undefined" && __WORKOS_CLIENT_ID__
    ? __WORKOS_CLIENT_ID__
    : (process.env.WORKOS_CLIENT_ID ?? "");

export const CONVEX_URL: string =
  typeof __CONVEX_URL__ !== "undefined" && __CONVEX_URL__
    ? __CONVEX_URL__
    : (process.env.NEXT_PUBLIC_CONVEX_URL ?? "");
