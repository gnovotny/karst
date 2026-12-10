import { Show, createSignal } from "solid-js"

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, cn } from "karst/catalog"

import { Cloud } from "@lucide/solid"
import { IconBrandGoogle, IconBrandVercel } from "../icons"
import { accounts, type Account } from "./data"

interface AccountSwitcherProps {
  isCollapsed: boolean
}

function AccountIcon(props: { account: Account }) {
  return (
    <>
      <Show when={props.account.icon === "vercel"}>
        <IconBrandVercel />
      </Show>
      <Show when={props.account.icon === "google"}>
        <IconBrandGoogle />
      </Show>
      <Show when={props.account.icon === "cloud"}>
        <Cloud />
      </Show>
    </>
  )
}

export function AccountSwitcher(props: AccountSwitcherProps) {
  const [selectedAccount, setSelectedAccount] = createSignal(accounts[0])

  return (
    <Select
      value={selectedAccount()}
      onChange={setSelectedAccount}
      options={accounts}
      optionValue="email"
      optionTextValue="label"
      placeholder="Select an account"
      placement="bottom-start"
      disallowEmptySelection
      itemComponent={(props) => (
        <SelectItem item={props.item}>
          <div class="flex items-center gap-3 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-foreground">
            <AccountIcon account={props.item.rawValue} />
            {props.item.rawValue.email}
          </div>
        </SelectItem>
      )}
      class={cn("flex h-[56px] items-center justify-center px-2")}
    >
      <SelectTrigger
        class={cn(
          "flex items-center gap-2 [&>span]:line-clamp-1 [&>span]:flex [&>span]:w-full [&>span]:items-center [&>span]:gap-1 [&>span]:truncate [&_svg]:size-4 [&_svg]:shrink-0",
          props.isCollapsed &&
            "flex size-9 shrink-0 items-center justify-center p-0 [&>span]:w-auto [&>svg]:hidden"
        )}
        aria-label="Select account"
      >
        <SelectValue<Account>>
          {(state) => (
            <>
              <AccountIcon account={state.selectedOption()} />
              <div class={cn("ml-2", props.isCollapsed && "hidden")}>
                {state.selectedOption().label}
              </div>
            </>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent />
    </Select>
  )
}
