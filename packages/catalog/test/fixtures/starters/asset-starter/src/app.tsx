import pLimit from "p-limit";

const limit = pLimit(1);

export default function App() {
  return <main>Asset starter: {limit.concurrency} at a time</main>;
}
