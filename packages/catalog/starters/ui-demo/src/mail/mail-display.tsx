import { createMemo, Show } from "solid-js"

import {
  Avatar,
  AvatarFallback,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Separator,
  SwitchRoot,
  SwitchControl,
  SwitchLabel,
  SwitchThumb,
  TextField,
  TextFieldTextArea,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "karst/catalog"

import { Archive, Clock, EllipsisVertical, Forward, Reply, ReplyAll, Trash2 } from "@lucide/solid"
import { mails } from "./data"
import { mail } from "./use-mail"

export function MailDisplay() {
  const data = createMemo(() => mails.find((item) => item.id === mail.selected) ?? null)

  return (
    <div class="flex h-full flex-col">
      <div class="flex items-center p-2">
        <div class="flex items-center gap-2">
          <Tooltip openDelay={0} closeDelay={0}>
            <TooltipTrigger as={Button} variant="ghost" size="icon" disabled={!data()}>
              <Archive />
              <span class="sr-only">Archive</span>
            </TooltipTrigger>
            <TooltipContent>Archive</TooltipContent>
          </Tooltip>
          <Tooltip openDelay={0} closeDelay={0}>
            <TooltipTrigger as={Button} variant="ghost" size="icon" disabled={!data()}>
              <Trash2 />
              <span class="sr-only">Move to trash</span>
            </TooltipTrigger>
            <TooltipContent>Move to trash</TooltipContent>
          </Tooltip>
          <Separator orientation="vertical" class="mx-2 h-6" />
          <Tooltip openDelay={0} closeDelay={0}>
            <TooltipTrigger as={Button} variant="ghost" size="icon" disabled={!data()}>
              <Clock />
              <span class="sr-only">Snooze</span>
            </TooltipTrigger>
            <TooltipContent>Snooze</TooltipContent>
          </Tooltip>
        </div>
        <div class="ml-auto flex items-center gap-2">
          <Tooltip openDelay={0} closeDelay={0}>
            <TooltipTrigger as={Button} variant="ghost" size="icon" disabled={!data()}>
              <Reply />
              <span class="sr-only">Reply</span>
            </TooltipTrigger>
            <TooltipContent>Reply</TooltipContent>
          </Tooltip>
          <Tooltip openDelay={0} closeDelay={0}>
            <TooltipTrigger as={Button} variant="ghost" size="icon" disabled={!data()}>
              <ReplyAll />
              <span class="sr-only">Reply all</span>
            </TooltipTrigger>
            <TooltipContent>Reply all</TooltipContent>
          </Tooltip>
          <Tooltip openDelay={0} closeDelay={0}>
            <TooltipTrigger as={Button} variant="ghost" size="icon" disabled={!data()}>
              <Forward />
              <span class="sr-only">Forward</span>
            </TooltipTrigger>
            <TooltipContent>Forward</TooltipContent>
          </Tooltip>
        </div>
        <Separator orientation="vertical" class="mx-2 h-6" />
        <DropdownMenu placement="bottom-end">
          <DropdownMenuTrigger as={Button} variant="ghost" size="icon" disabled={!data()}>
            <EllipsisVertical />
            <span class="sr-only">More</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Mark as unread</DropdownMenuItem>
            <DropdownMenuItem>Star thread</DropdownMenuItem>
            <DropdownMenuItem>Add label</DropdownMenuItem>
            <DropdownMenuItem>Mute thread</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Separator />
      <Show
        when={data()}
        fallback={<div class="p-8 text-center text-muted-foreground">No message selected</div>}
      >
        {(item) => (
          <div class="flex flex-1 flex-col">
            <div class="flex items-start p-4">
              <div class="flex items-start gap-4 text-sm">
                <Avatar>
                  <AvatarFallback>
                    {item()
                      .name.split(" ")
                      .map((chunk) => chunk[0])
                      .join("")}
                  </AvatarFallback>
                </Avatar>
                <div class="grid gap-1">
                  <div class="font-semibold">{item().name}</div>
                  <div class="line-clamp-1 text-xs">{item().subject}</div>
                  <div class="line-clamp-1 text-xs">
                    <span class="font-medium">Reply-To:</span> {item().email}
                  </div>
                </div>
              </div>
              {item().date && (
                <div class="ml-auto text-xs text-muted-foreground">
                  {new Intl.DateTimeFormat("en-US", {
                    dateStyle: "medium",
                    timeStyle: "short"
                  }).format(new Date(item().date))}
                </div>
              )}
            </div>
            <Separator />
            <div class="flex-1 whitespace-pre-wrap p-4 text-sm">{item().text}</div>
            <Separator class="mt-auto" />
            <div class="p-4">
              <div class="grid gap-4">
                <TextField>
                  <TextFieldTextArea class="p-4" placeholder={`Reply ${item().name}...`} />
                </TextField>
                <div class="flex items-center">
                  <SwitchRoot class="flex items-center gap-2 text-xs font-normal">
                    <SwitchControl>
                      <SwitchThumb />
                    </SwitchControl>
                    <SwitchLabel>Mute this thread</SwitchLabel>
                  </SwitchRoot>
                  <Button size="sm" class="ml-auto">
                    Send
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </Show>
    </div>
  )
}
