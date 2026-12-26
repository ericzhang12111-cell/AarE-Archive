export interface Root { id:number, mount:string, volume:string, online:boolean, count:number }
export interface Row {
  id:number, root:number, path:string, kind:string, bytes:number, hash:string,
  picked:boolean, duplicate:boolean, online:boolean,
  title?:string, artist?:string, album?:string, year?:number, camera?:string,
  durationUs?:number, sampleRate?:number, isCueTrack?:boolean, trackNo?:number
}
export interface Page {roots:Root[],rows:Row[],total:number,count:number,deadCount?:number}
export interface Stats {added:number,changed:number,reused:number,moved:number,missing:number,skipped:number,elapsed:number}
export function size(bytes:number){
  const unit=bytes>=1073741824?3:bytes>=1048576?2:bytes>=1024?1:0
  return (bytes/1024**unit).toFixed(unit?1:0)+' '+['B','KB','MB','GB'][unit]
}
