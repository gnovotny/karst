import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Label,
  SwitchRoot,
  SwitchControl,
  SwitchThumb
} from "karst/catalog"

export function CookieSettings() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cookie Settings</CardTitle>
        <CardDescription>Manage your cookie settings here.</CardDescription>
      </CardHeader>
      <CardContent class="grid gap-6">
        <div class="flex items-center justify-between space-x-2">
          <Label for="necessary" class="flex flex-col space-y-1">
            <span>Strictly Necessary</span>
            <span class="font-normal leading-snug text-muted-foreground">
              These cookies are essential in order to use the website and use its features.
            </span>
          </Label>
          <SwitchRoot id="necessary" defaultChecked>
            <SwitchControl>
              <SwitchThumb />
            </SwitchControl>
          </SwitchRoot>
        </div>
        <div class="flex items-center justify-between space-x-2">
          <Label for="functional" class="flex flex-col space-y-1">
            <span>Functional Cookies</span>
            <span class="font-normal leading-snug text-muted-foreground">
              These cookies allow the website to provide personalized functionality.
            </span>
          </Label>
          <SwitchRoot id="functional">
            <SwitchControl>
              <SwitchThumb />
            </SwitchControl>
          </SwitchRoot>
        </div>
        <div class="flex items-center justify-between space-x-2">
          <Label for="performance" class="flex flex-col space-y-1">
            <span>Performance Cookies</span>
            <span class="font-normal leading-snug text-muted-foreground">
              These cookies help to improve the performance of the website.
            </span>
          </Label>
          <SwitchRoot id="performance">
            <SwitchControl>
              <SwitchThumb />
            </SwitchControl>
          </SwitchRoot>
        </div>
      </CardContent>
      <CardFooter>
        <Button variant="secondary" class="w-full">
          Save preferences
        </Button>
      </CardFooter>
    </Card>
  )
}
