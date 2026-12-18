import Link from "next/link";
import s from "./lab.module.css";

const PROTOS = [
  { href: "/lab/treemap", name: "Treemap", what: "Namespaces contain workloads contain pods. Area is pod count. Best at what a thing is and what it sits inside." },
  { href: "/lab/racks", name: "Racks", what: "One rack per node, pods grouped by namespace inside. Best at telling a machine problem from an app problem." },
  { href: "/lab/flow", name: "Flow", what: "Service to workload to pods to volume, one band per namespace. Best at what a failure affects." },
];

export default function LabIndex() {
  return (
    <main className={s.main}>
      <h1 className={s.h1}>Cluster map prototypes</h1>
      <p className={s.lede}>Three ways to see what is broken and what it affects. Each reads the live cluster; add <code>?synthetic=10000</code> for the seeded 10k-pod dataset.</p>
      <ul className={s.list}>
        {PROTOS.map((p) => (
          <li key={p.href}>
            <Link href={p.href} className={s.card}><b>{p.name}</b><span>{p.what}</span></Link>
            <Link href={`${p.href}?synthetic=10000`} className={s.alt}>Synthetic 10k</Link>
          </li>
        ))}
      </ul>
      <p className={s.keys}>Keys on every map: <kbd>n</kbd> next broken, <kbd>b</kbd> blast radius, arrows move, <kbd>Enter</kbd> zoom in, <kbd>Esc</kbd> zoom out, <kbd>+</kbd> <kbd>-</kbd> zoom.</p>
    </main>
  );
}
