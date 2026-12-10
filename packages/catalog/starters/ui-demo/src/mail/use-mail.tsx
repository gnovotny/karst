import { createStore } from "solid-js"

import { mails, type MailMessage } from "./data"

type Config = {
  selected: MailMessage["id"] | null
}

export const [mail, setMail] = createStore<Config>({
  selected: mails[0].id
})
