import {api,readBody} from '@/server/http';
import {requireSameOrigin} from '@/server/config';
import {attachmentOperation,uploadRecordAttachment,downloadRecordAttachment} from '@/server/record-attachments';
export const runtime='nodejs';
export const dynamic='force-dynamic';
type Context={params:Promise<{pageId:string}>};
export async function POST(request:Request,context:Context){return api(async()=>{requireSameOrigin(request);return attachmentOperation((await context.params).pageId,await readBody(request,65536));},200,request);}
export async function PUT(request:Request,context:Context){return api(async()=>{requireSameOrigin(request);return uploadRecordAttachment((await context.params).pageId,request);},200,request);}
export async function GET(request:Request,context:Context){return api(async()=>downloadRecordAttachment((await context.params).pageId,request),200,request);}
