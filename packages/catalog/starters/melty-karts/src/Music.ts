import { Howl } from "howler";

// The music streams from the upstream site; a failed load disables that track and the game runs on.
const MUSIC_URL = "https://clinuxrulz.github.io/melty-karts/music/somewhat-good-karts/";
function disableMusic(this: Howl) {
  console.warn("Music failed to load; playing without it.");
  this.unload();
}

export const introMusic = new Howl({
  src: MUSIC_URL + "KARTS!.ogg",
  onloaderror: disableMusic,
  volume: 0.5,
  loop: true,
});

export const characterSelectionMusic = new Howl({
  src: MUSIC_URL + "Choose Your Racer.ogg",
  onloaderror: disableMusic,
  volume: 0.5,
  loop: true,
});

export const raceMusic = new Howl({
  src: MUSIC_URL + "Flowey Speedway.ogg",
  onloaderror: disableMusic,
  volume: 0.5,
  loop: true,
});

export const raceMusicRainbowWay = new Howl({
  src: MUSIC_URL + "Rainbow Way.ogg",
  onloaderror: disableMusic,
  volume: 0.5,
  loop: true,
});