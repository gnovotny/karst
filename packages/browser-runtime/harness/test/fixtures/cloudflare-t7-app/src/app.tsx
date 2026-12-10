import "./app.css";
import { Title } from "@solidjs/meta";
import { Router } from "./router";

export default function App() {
  return (
    <>
      <Title>T7 probe</Title>
      <Router>{(props) => props.children}</Router>
    </>
  );
}
