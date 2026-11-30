// The one client entry (built to public/assets/app.js). Mounts every island placeholder the server rendered
// (`<span data-island="Name" data-props="{json}">`, see src/islands/island.tsx) and wires the small behaviours.
import { render } from "hono/jsx/dom";
import { registry } from "../islands/island";
import "../islands";
import { initBehaviors } from "./behaviors";

function mount() {
  document.querySelectorAll<HTMLElement>("[data-island]").forEach((el) => {
    if (el.parentElement?.closest("[data-island]")) return; // nested islands come along with their parent
    const Comp = registry[el.dataset.island ?? ""];
    if (!Comp) { console.error(`unknown island ${el.dataset.island}`); return; }
    let props: object = {};
    try { props = JSON.parse(el.dataset.props ?? "{}"); } catch { /* render with no props */ }
    el.replaceChildren();
    render(<Comp {...props} />, el);
  });
}

initBehaviors();
mount();
