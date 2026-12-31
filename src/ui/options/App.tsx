import { format } from "../../core/messages";
import { PRODUCT_NAME } from "../shared/product";
import { OverlaySettings } from "./Overlay";

export function App() {
  return (
    <main className="fb-main">
      <h1 className="fb-h1">{PRODUCT_NAME}</h1>
      <p className="fb-muted">{format("privacy.neverSaved")}</p>
      <OverlaySettings />
    </main>
  );
}
