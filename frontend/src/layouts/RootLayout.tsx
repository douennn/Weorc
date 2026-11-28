import { Outlet } from "react-router";

// Root layout: the boundary + outlet every route renders through — the
// AppShell route below mounts the chrome.
export default function RootLayout() {
  return <Outlet />;
}
