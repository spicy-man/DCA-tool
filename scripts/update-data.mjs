import {refreshAll, recoverSentiment} from '../server/updater.mjs';
import {hasBlockingDataGap,isFundsHealthy} from '../public/js/domain/data-health.mjs';
try{
 if (process.argv.includes('--recover-sentiment')) {
  if (process.argv.length !== 4 || process.argv[2] !== '--recover-sentiment' || !process.argv[3].trim() || process.argv[3].startsWith('-')) {
   throw Error('用法：npm run update-data -- --recover-sentiment <数据目录>');
  }
  const status = await recoverSentiment({dataDir:process.argv[3]});
  console.log(JSON.stringify(status.results[0],null,2));
  if (!status.results[0].ok) process.exitCode=1;
 } else {
  const includeFunds=!process.env.REFRESH_SOURCES;
  const status=await refreshAll({skipFresh:process.argv.includes('--scheduled'),catchUp:process.argv.includes('--catch-up'),includeFunds,
   ...(process.env.REFRESH_SOURCES ? {sources:process.env.REFRESH_SOURCES.split(',')} : {})});
  console.log(JSON.stringify(status,null,2));
  if(hasBlockingDataGap(status,Date.parse(status.checkedAt))||(includeFunds&&!isFundsHealthy(status.funds)))process.exitCode=1;
 }
}catch(error){
 console.error('数据更新任务失败；请检查来源连接及本地文件。',error?.publicMessage||error?.message||error);
 process.exitCode=1;
}
