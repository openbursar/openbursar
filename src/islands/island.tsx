// Islands: the interactive bits of an otherwise server-rendered page.
//
// `island("Name", Component)` returns the component to use in server JSX. It renders a placeholder
// `<span data-island="Name" data-props='{"json":"props"}'>` that already contains the component's initial markup
// (so the page is complete before any JS runs). The one client entry (src/client/main.tsx) finds the placeholders,
// looks the name up in `registry` and mounts the component with hono/jsx/dom. Props therefore must be JSON.
import type { Child } from "hono/jsx";

export const registry: Record<string, (props: any) => Child> = {};

export function island<P extends object>(name: string, Comp: (props: P) => Child) {
  registry[name] = Comp as (props: any) => Child;
  return (props: P) => (
    <span data-island={name} data-props={JSON.stringify(props)}>
      <Comp {...props} />
    </span>
  );
}
