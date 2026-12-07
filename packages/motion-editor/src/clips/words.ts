import { MAX_FILM_SECONDS } from '@openartifactsai/motion-core';

const seconds = (value: number): string => String(Math.round(value * 10) / 10);

// Trimming and splitting a video scene.
export const TRIM = 'Trim';
export const SPLIT = 'Split';
export const START = 'Start';
export const END = 'End';
export const SECONDS_UNIT = 's';
export const trimStartOf = (name: string, number: number): string => `Start of ${name}, scene ${number}`;
export const trimEndOf = (name: string, number: number): string => `End of ${name}, scene ${number}`;
export const intoVideo = (second: number): string => `${seconds(second)} seconds into the video`;
export const tipSeconds = (second: number): string => `${seconds(second)} s`;
export const DRAG_TO_TRIM = 'Drag, or press the arrow keys, to trim the scene';
export const TRIMMED_STAYS = 'Trimmed parts stay in the video file.';
export const TRIM_NOTE = 'Trimmed parts stay in the video file. Anyone who can open this animation, or a copy of it, can download that file.';
export const trimStartField = 'Start in the video';
export const trimEndField = 'End in the video';
export const sceneTrimmed = (number: number): string => `Scene ${number} trimmed`;
export const TRIM_STALE = 'This scene was edited after that trim, so nothing changed. You can drag its ends to trim it again.';
export const SPLIT_STALE = 'This scene was edited after that split, so nothing changed.';
export const UNDO_WHILE_WORKING = (agent: string): string => `Undo is off while ${agent} is working.`;
export const REDO_WHILE_WORKING = (agent: string): string => `Redo is off while ${agent} is working.`;
export const TRIM_TOO_LONG = 'That would take the animation past its longest length.';
export const TRIM_PAST_END = 'The video ends before that.';
export const NOT_WRITTEN = 'Couldn’t save that change. Try again.';
export const SPLIT_AT_PLAYHEAD = 'Split at playhead';
export const SPLIT_HINT = 'Cuts this scene in two at the playhead. You can also press S when a trim handle has focus.';
export const SPLIT_DONE = 'Scene split in two';
export const SPLIT_PLACE = 'Put the playhead in this scene, at least half a second from either end.';
export const SPLIT_WAIT = 'Still updating the animation. Try again in a moment.';
export const SPLIT_LOOKS = 'This scene has colors, sizes, or text styles you set yourself, so it can’t be split.';
export const SPLIT_BARE = 'This scene shows more than its video, so it can’t be split.';
export const SPLIT_OTHER = 'This scene can’t be split.';

// Adding a video from a file.
export const ADD_VIDEO = 'Add video';
export const ADD_VIDEO_AFTER = 'Add video after this scene';
export const ADD = 'Add';
export const CANCEL = 'Cancel';
export const DONE = 'Done';
export const CHOOSE_FILE = 'Choose a video file';
export const DROP_HERE = 'Drop a video here, or choose a file.';
export const READING = 'Reading the video…';
export const PREPARING = 'Preparing the video…';
export const SAVING = 'Saving…';
export const PLAY_PART = 'Play the part';
export const PAUSE_PART = 'Pause';
export const PART_START = 'Start of the part';
export const PART_END = 'End of the part';
export const PART_STRIP = 'The video, with the part to add';
export const partNote = (part: number, total: number, longest: number): string =>
  `This part is ${seconds(part)} s of the video’s ${seconds(total)} s. Only this part is stored, and it can be up to ${seconds(longest)} s long.`;
export const RIGHTS_NOTE = 'Only add video you have the rights to.';
export const addedAs = (scene: number): string => `Added as scene ${scene}.`;
export const addedToBlank = (agent: string): string => `Your video is in. Ask ${agent} to make an animation around it, or add more.`;
export const videoAddedAs = (scene: number): string => `Video added as scene ${scene}`;
export const askFit = (agent: string): string => `Ask ${agent} to fit it in`;
export const ADD_VIDEO_STALE = 'The animation changed after that video was added, so nothing changed.';
export const NOT_A_VIDEO = 'That file isn’t a video this page can read. Try an MP4 or a MOV.';
export const CANT_READ = 'This browser can’t read that video. You can convert it to MP4 or try another browser.';
export const CANT_PREPARE = 'This browser can’t prepare videos for an animation. Try another browser.';
export const TOO_LONG_TO_STORE = 'That part is too long to store. Pick a shorter part.';
export const COULDNT_ADD = 'Couldn’t add the video. Try again.';
export const AGENT_WORKING = (agent: string): string => `You can add a video once ${agent} has finished.`;
export const NO_ROOM_FILES = 'This animation has as many files as it can hold, so no video can be added.';
export const NO_ROOM_SCENES = 'This animation has as many scenes as it can hold, so no video can be added.';
export const NO_ROOM_LENGTH = 'This animation is as long as it can be, so no video can be added.';
export const NO_ROOM_VIDEOS = 'This animation has as many added videos as it can hold.';
export const NOT_SCENES = 'Videos can be added only to an animation made of scenes.';

// Taking an added video back out.
export const REMOVE_VIDEO = 'Remove video';
export const VIDEO_REMOVED = 'Video removed';
export const REMOVE_STALE = 'That scene changed since, so nothing changed.';
export const REMOVE_WHILE_ADDING = 'A video is still being added. Try again once it’s in.';

// Adding photos, and several files at once.
export const ADD_PHOTO = 'Add photo';
export const ADD_PHOTO_AFTER = 'Add photo after this scene';
export const ADD_VIDEO_OR_PHOTO = 'Add video or photo';
export const UPLOAD_VIDEO = 'Upload a video';
export const UPLOAD_PHOTO = 'Upload a photo';
export const REMOVE_PHOTO = 'Remove photo';
export const PHOTO_REMOVED = 'Photo removed';
export const CHOOSE_PHOTO = 'Choose a photo';
export const CHOOSE_MEDIA = 'Choose files';
export const DROP_PHOTO_HERE = 'Drop a photo here, or choose a file.';
export const DROP_MEDIA_HERE = 'Drop videos or photos here, or choose files.';
export const LENGTH = 'Length';
export const DESCRIPTION = 'Description';
export const DESCRIPTION_PLACEHOLDER = 'For screen readers: “Our shop at night”';
export const IN_SECONDS = 'In seconds';
export const ADD_ON_ROW = 'Add on its own row';
export const ADDED_ON_ROW = 'Added on its own row at the playhead.';
export const VIDEO_ADDED_ON_ROW = 'Video added on its own row';
export const DESCRIPTION_FULL = 'Description is full';
export const DESCRIPTION_SAVED = 'Description saved';
export const DESCRIPTION_STALE = 'This scene was edited after that change, so its description stays as it is.';
export const DESCRIPTION_STEP_SAYS = { undo: 'Description undone', redo: 'Description redone' } as const;
export const RIGHTS_NOTE_MEDIA = 'Only add what you have the rights to.';
export const NOT_MEDIA = 'That file isn’t a photo or video this page can read. Try a JPEG, PNG, MP4, or MOV.';
export const NOT_MEDIA_SHORT = 'Not a photo or video';
export const NOT_A_PICTURE = 'That file isn’t a photo this page can read. Try a JPEG or PNG.';
export const CANT_READ_PICTURE = 'Couldn’t read that picture. Try a JPEG or PNG.';
export const PICTURE_TOO_LARGE = 'That picture is too large. Try a smaller one.';
export const SVG_REFUSED = 'Can’t add this SVG. Try a PNG.';
export const TOO_LARGE = 'Too large';
export const NO_ROOM_SHORT = 'No room left';
export const LEFT_OUT = 'Left out';
export const FILES_TO_ADD = 'Files to add';
export const READING_FILE = 'Reading the file…';
export const AGENT_WORKING_MEDIA = (agent: string): string => `You can add photos and videos once ${agent} has finished.`;
export const photoAddedAs = (scene: number): string => `Photo added as scene ${scene}`;
export const addedPhotoToBlank = (agent: string): string => `Your photo is in. Ask ${agent} to make an animation around it, or add more.`;
export const addedFilesToBlank = (agent: string): string => `Your files are in. Ask ${agent} to make an animation around them, or add more.`;
export const addedScenes = (first: number, last: number): string => `Added as scenes ${first} to ${last}.`;
const many = (count: number, one: string, other: string): string => `${count} ${count === 1 ? one : other}`;
/** What adding several files at once came to, read out: `silent` added without their sound, `skipped` not added. */
export const scenesAdded = (count: number, first: number, skipped = 0, silent = 0, videosOnly = false): string => {
  if (count === 1 && skipped === 0 && silent === 0 && !videosOnly) return `Added as scene ${first}`;
  const tail = [silent > 0 ? `${silent} without sound` : '', skipped > 0 ? `${skipped} skipped` : ''].filter((part) => part !== '');
  return [`${many(count, videosOnly ? 'video' : 'scene', videosOnly ? 'videos' : 'scenes')} added from scene ${first}`, ...tail].join(', ');
};
export const NO_VIDEOS_ADDED = 'No videos were added.';
export const NOTHING_ADDED = 'Nothing was added.';
export const ADDED_WITHOUT_SOUND = 'Added without sound';
export const EDIT = 'Edit';
export const editNamed = (name: string): string => `Edit ${name}`;
export const trimNamed = (name: string): string => `Trim ${name}`;
export const NO_DESCRIPTION = 'No description';
export const moveUp = (name: string): string => `Move up ${name}`;
export const movedTo = (name: string, number: number, total: number): string => `${name} moved to ${number} of ${total}`;
export const leftOutNamed = (name: string): string => `Left out ${name}`;
export const nowSeconds = (name: string, value: number): string => `${name} is now ${many(value, 'second', 'seconds')}`;
export const partOfWhole = (part: number, whole: number): string => `${seconds(part)} s of ${seconds(whole)} s`;
/** A film's longest length as said in a note: "5-minute", "10-hour". */
export const limitSpan = (limit: number): string =>
  limit % 3600 === 0 ? `${limit / 3600}-hour` : limit % 60 === 0 ? `${limit / 60}-minute` : `${seconds(limit)}-second`;
/** Why one file of several was not added, said on its row. */
export const ROW_NOTES = {
  'not-video': 'Not a video',
  unread: 'Couldn’t read this file',
  unreadable: 'This browser can’t read it',
  'cant-make': 'This browser can’t prepare it',
  'too-long': 'Too long to store',
  failed: 'Couldn’t add it. Try again.',
  scenes: 'No room for more scenes',
  videos: 'No room for more videos',
  files: 'No room for more files',
  length: `Over the ${limitSpan(MAX_FILM_SECONDS)} limit`,
} as const;
export type RowNote = keyof typeof ROW_NOTES;
export const askFitThem = (agent: string): string => `Ask ${agent} to fit them in`;
export const ADD_FILES = 'Add files';
export const addCount = (count: number): string => `Add ${count}`;
export const filesReady = (ready: number, skipped: number): string =>
  `${ready} ${ready === 1 ? 'file' : 'files'} ready${skipped > 0 ? `, ${skipped} skipped` : ''}`;
export const preparingFile = (number: number, total: number): string => `Preparing file ${number} of ${total}…`;
export const savingFile = (number: number, total: number): string => `Saving file ${number} of ${total}…`;
export const leftOut = (count: number, most: number): string => `${count} more ${count === 1 ? 'file' : 'files'} left out. You can add ${most} at a time.`;
export const leaveOut = (name: string): string => `Leave out ${name}`;
export const putBackIn = (name: string): string => `Add ${name} after all`;
export const fileSeconds = (value: number): string => `${seconds(value)} s`;
export const SAY_ADDED_VIDEO = 'Fit in the video I added';
export const SAY_ADDED_PHOTO = 'Fit in the photo I added';
export const SAY_ADDED_FILES = 'Fit in the photos and videos I added';

// Videos kept on another computer.
export const localVideosTitle = (count: number): string =>
  count === 1 ? 'A video in this animation is kept on another computer' : `${count} videos in this animation are kept on another computer`;
export const localVideosDetail = (names: readonly string[]): string =>
  `${names.join(', ')} can’t play here, so ${names.length === 1 ? 'its scene shows' : 'their scenes show'} nothing in ${names.length === 1 ? 'its' : 'their'} place. Add ${names.length === 1 ? 'it' : 'them'} again from a file to see ${names.length === 1 ? 'it' : 'them'} here.`;
export const WHATS_SAID = 'What’s said';
export const WHATS_SAID_HINT = 'Optional. Shown as captions.';
export const SAID_TOO_LONG = 'Your words are too long for this scene’s captions, so they weren’t saved. Shorten them to save.';
export const SOUND_NOT_KEPT = 'This browser couldn’t keep the video’s sound, so the scene is silent.';
export const addedVideosToBlank = (agent: string): string => `Your videos are in. Ask ${agent} to make an animation around them, or add more.`;
export const USE_CAPTION_FILE = 'Use SRT or VTT';
export const REMOVE = 'Remove';
export const REMOVE_CAPTION_FILE = 'Remove caption file';
export const CAPTION_FILE_REMOVED = 'Caption file removed';
export const CAPTION_FILE_UNREAD = 'Couldn’t read captions from that file. Use an SRT or VTT file under 1 MB.';
export const captionsFromFile = (count: number): string =>
  count === 0 ? 'No captions from your file in this part' : count === 1 ? '1 caption from your file' : `${count} captions from your file`;
export const lastDidNotFit = (count: number): string => (count === 1 ? 'The last caption didn’t fit.' : `The last ${count} captions didn’t fit.`);
/** Why a removed video or photo can't go back in now: what has run out, and what to ask the agent for. */
export const noRoomToPutBack = (kind: 'video' | 'photo', block: 'scenes' | 'length' | 'files', agent: string): string =>
  `There’s no room to put the ${kind} back. Ask ${agent} to ${block === 'scenes' ? 'remove a scene' : block === 'length' ? 'shorten the animation' : 'remove files it no longer uses'}, then undo again.`;
/** A removed video or photo whose place has gone. */
export const putBackGone = (kind: 'video' | 'photo'): string =>
  kind === 'photo' ? 'Couldn’t put the photo back. You can add it again.' : 'The animation has changed since, so the video can’t be put back. You can add it again.';
