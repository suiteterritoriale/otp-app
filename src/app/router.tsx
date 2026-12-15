import { Spinner } from "@gouvfr-lasuite/ui-components";
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
} from "@tanstack/react-router";
import { AccountScreen } from "./screens/account";
import { AccountsScreen } from "./screens/accounts";
import { LinkScreen } from "./screens/add";
import { ConfirmScreen } from "./screens/confirm";
import { ExportScreen } from "./screens/export";
import { ImportScreen } from "./screens/import";
import { ManualScreen } from "./screens/manual";
import { ScanScreen } from "./screens/scan";
import { SettingsScreen } from "./screens/settings";
import { SetupScreen } from "./screens/setup";
import { LoadErrorScreen, UnlockScreen } from "./screens/unlock";
import { useVault } from "./vault-context";

// Every route below requires an unlocked vault: the root renders the setup or
// unlock screen instead of the route while that is not the case.
function Root() {
  const { status } = useVault();
  return (
    <div className="app">
      {status === "loading" && (
        <div className="hero">
          <Spinner size="lg" />
        </div>
      )}
      {status === "error" && <LoadErrorScreen />}
      {status === "empty" && <SetupScreen />}
      {status === "locked" && <UnlockScreen />}
      {status === "unlocked" && <Outlet />}
    </div>
  );
}

// Unknown paths go back to the account list rather than an English 404.
const rootRoute = createRootRoute({ component: Root, notFoundComponent: () => <Navigate to="/" replace /> });

const routes = [
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: AccountsScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/add/link", component: LinkScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/add/scan", component: ScanScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/add/manual", component: ManualScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/add/confirm", component: ConfirmScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/accounts/$id", component: AccountScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/export", component: ExportScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/import", component: ImportScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsScreen }),
];

// Hash history: static hosting needs no rewrite rules and paths never reach a
// server.
export const router = createRouter({
  routeTree: rootRoute.addChildren(routes),
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
