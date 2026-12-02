package clubtrack;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.awt.Desktop;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
public class ClubTrackServer {
private static final List<Asset> assets=new ArrayList<>();
private static final List<Handover> handovers=new ArrayList<>();
private static final Path PUBLIC=Path.of("public").toAbsolutePath().normalize();
private static final int MAX_BODY_SIZE=1024*1024;
public static void main(String[] args)throws IOException{
seed();
int port=args.length>0?Integer.parseInt(args[0]):3000;
HttpServer server=HttpServer.create(new InetSocketAddress(port),0);
server.createContext("/",ClubTrackServer::handle);
server.setExecutor(Executors.newCachedThreadPool());
server.start();
System.out.println("ClubTrack is running at http://localhost:"+port);
try{
if(Desktop.isDesktopSupported())Desktop.getDesktop().browse(new URI("http://localhost:"+port));
}catch(Exception ignored){
System.out.println("Open http://localhost:"+port+" in a browser.");
}
}
private static synchronized void handle(HttpExchange e)throws IOException{
String path=e.getRequestURI().getPath();
String method=e.getRequestMethod();
try{
if(path.equals("/api/dashboard")&&method.equals("GET")){dashboard(e);return;}
if(path.equals("/api/assets")&&method.equals("GET")){json(e,200,assetsJson());return;}
if(path.equals("/api/assets")&&method.equals("POST")){addAsset(e);return;}
if(path.equals("/api/handovers")&&method.equals("GET")){json(e,200,handoversJson());return;}
if(path.equals("/api/handovers")&&method.equals("POST")){addHandover(e);return;}
Matcher approval=Pattern.compile("^/api/handovers/(\\d+)/approve$").matcher(path);
if(approval.matches()&&method.equals("PATCH")){approve(e,Long.parseLong(approval.group(1)));return;}
if(path.startsWith("/api/")){json(e,404,"{\"error\":\"API endpoint not found.\"}");return;}
if(!method.equals("GET")&&!method.equals("HEAD")){e.getResponseHeaders().set("Allow","GET, HEAD");e.sendResponseHeaders(405,-1);e.close();return;}
serveStatic(e,path);
}catch(IllegalArgumentException ex){
json(e,400,errorJson(ex.getMessage()));
}catch(Exception ex){
System.err.println("Server error: "+ex.getMessage());
json(e,500,"{\"error\":\"An internal server error occurred.\"}");
}
}
private static void dashboard(HttpExchange e)throws IOException{
long available=assets.stream().filter(a->a.status.equals("Available")).count();
long pending=handovers.stream().filter(h->h.status.equals("Pending approval")).count();
List<Handover> recent=handovers.stream().sorted((a,b)->Long.compare(b.id,a.id)).limit(5).toList();
json(e,200,"{\"total\":"+assets.size()+",\"available\":"+available+",\"assigned\":"+(assets.size()-available)+",\"pending\":"+pending+",\"recent\":"+jsonHandovers(recent)+"}");
}
private static void addAsset(HttpExchange e)throws IOException{
Map<String,String> fields=fields(e);
String name=clean(fields.get("name"));
String code=clean(fields.get("code"));
if(blank(name)||blank(code))throw new IllegalArgumentException("Asset name and ID are required.");
if(assets.stream().anyMatch(a->a.code.equalsIgnoreCase(code)))throw new IllegalArgumentException("That asset ID already exists.");
Asset asset=new Asset(nextAssetId(),name,value(fields,"category","Other"),code,value(fields,"condition","Good"),value(fields,"location","Not specified"),"Unassigned","Available");
assets.add(asset);
json(e,201,asset.json());
}
private static void addHandover(HttpExchange e)throws IOException{
Map<String,String> fields=fields(e);
long assetId=number(fields.get("assetId"));
Asset asset=findAsset(assetId);
String from=clean(fields.get("from"));
String to=clean(fields.get("to"));
String dueDate=clean(fields.get("dueDate"));
if(asset==null||blank(from)||blank(to)||blank(dueDate))throw new IllegalArgumentException("Complete all required handover fields.");
if(!validDate(dueDate))throw new IllegalArgumentException("Enter a valid return date.");
if(from.equalsIgnoreCase(to))throw new IllegalArgumentException("Outgoing and incoming members cannot be the same.");
if(!asset.status.equals("Available")&&!asset.holder.equalsIgnoreCase(from))throw new IllegalArgumentException("The chosen asset is not held by the stated outgoing member.");
if(handovers.stream().anyMatch(h->h.assetId==asset.id&&h.status.equals("Pending approval")))throw new IllegalArgumentException("This asset already has a pending handover request.");
Handover handover=new Handover(nextHandoverId(),asset.id,from,to,value(fields,"club","General"),dueDate,value(fields,"notes",""),value(fields,"condition",asset.condition),"Pending approval",LocalDate.now().toString());
handovers.add(handover);
json(e,201,handover.json());
}
private static void approve(HttpExchange e,long id)throws IOException{
Handover handover=handovers.stream().filter(h->h.id==id&&h.status.equals("Pending approval")).findFirst().orElse(null);
if(handover==null){json(e,404,errorJson("Pending handover not found."));return;}
Asset asset=findAsset(handover.assetId);
if(asset==null){json(e,400,errorJson("The asset linked to this handover no longer exists."));return;}
if(!asset.status.equals("Available")&&!asset.holder.equalsIgnoreCase(handover.from)){json(e,409,errorJson("The asset holder has changed. This handover cannot be approved."));return;}
handover.status="Completed";
asset.holder=handover.to;
asset.status="Assigned";
asset.condition=handover.condition;
json(e,200,handover.json());
}
private static Map<String,String> fields(HttpExchange e)throws IOException{
byte[] bytes=e.getRequestBody().readNBytes(MAX_BODY_SIZE+1);
if(bytes.length>MAX_BODY_SIZE)throw new IllegalArgumentException("Request body is too large.");
String input=new String(bytes,StandardCharsets.UTF_8);
return parseJson(input);
}
private static Map<String,String> parseJson(String input){
Map<String,String> result=new java.util.HashMap<>();
Pattern pattern=Pattern.compile("\"((?:\\\\.|[^\"\\\\])+)\"\\s*:\\s*(?:\"((?:\\\\.|[^\"\\\\])*)\"|(-?\\d+))");
Matcher matcher=pattern.matcher(input);
while(matcher.find()){
String key=unescape(matcher.group(1));
String value=matcher.group(2)!=null?unescape(matcher.group(2)):matcher.group(3);
result.put(key,value);
}
if(!input.trim().startsWith("{")||!input.trim().endsWith("}"))throw new IllegalArgumentException("Invalid JSON request body.");
return result;
}
private static String unescape(String value){
StringBuilder result=new StringBuilder();
for(int i=0;i<value.length();i++){
char c=value.charAt(i);
if(c!='\\'){result.append(c);continue;}
if(++i>=value.length())throw new IllegalArgumentException("Invalid JSON escape sequence.");
char next=value.charAt(i);
switch(next){
case '"':result.append('"');break;
case '\\':result.append('\\');break;
case '/':result.append('/');break;
case 'b':result.append('\b');break;
case 'f':result.append('\f');break;
case 'n':result.append('\n');break;
case 'r':result.append('\r');break;
case 't':result.append('\t');break;
case 'u':
if(i+4>=value.length())throw new IllegalArgumentException("Invalid Unicode escape.");
try{result.append((char)Integer.parseInt(value.substring(i+1,i+5),16));}catch(NumberFormatException ex){throw new IllegalArgumentException("Invalid Unicode escape.");}
i+=4;
break;
default:throw new IllegalArgumentException("Invalid JSON escape sequence.");
}
}
return result.toString();
}
private static void serveStatic(HttpExchange e,String requested)throws IOException{
String relative;
try{relative=java.net.URLDecoder.decode(requested,StandardCharsets.UTF_8);}catch(Exception ex){json(e,400,errorJson("Invalid file path."));return;}
if(relative.equals("/"))relative="index.html";
else relative=relative.replaceFirst("^/","");
Path file=PUBLIC.resolve(relative).normalize();
if(!file.startsWith(PUBLIC)||!Files.exists(file)||!Files.isRegularFile(file)){e.sendResponseHeaders(404,-1);e.close();return;}
String name=file.getFileName().toString().toLowerCase();
String type=name.endsWith(".html")?"text/html":name.endsWith(".css")?"text/css":name.endsWith(".js")?"application/javascript":name.endsWith(".json")?"application/json":name.endsWith(".svg")?"image/svg+xml":name.endsWith(".png")?"image/png":name.endsWith(".jpg")||name.endsWith(".jpeg")?"image/jpeg":name.endsWith(".webp")?"image/webp":"application/octet-stream";
byte[] bytes=Files.readAllBytes(file);
e.getResponseHeaders().set("Content-Type",type+"; charset=utf-8");
e.getResponseHeaders().set("X-Content-Type-Options","nosniff");
if(e.getRequestMethod().equals("HEAD")){e.sendResponseHeaders(200,-1);e.close();return;}
e.sendResponseHeaders(200,bytes.length);
e.getResponseBody().write(bytes);
e.close();
}
private static void json(HttpExchange e,int status,String body)throws IOException{
byte[] bytes=body.getBytes(StandardCharsets.UTF_8);
e.getResponseHeaders().set("Content-Type","application/json; charset=utf-8");
e.getResponseHeaders().set("Cache-Control","no-store");
e.getResponseHeaders().set("X-Content-Type-Options","nosniff");
e.sendResponseHeaders(status,bytes.length);
e.getResponseBody().write(bytes);
e.close();
}
private static String errorJson(String message){return "{\"error\":\""+escape(message)+"\"}";}
private static String assetsJson(){return "["+String.join(",",assets.stream().map(Asset::json).toList())+"]";}
private static String handoversJson(){return jsonHandovers(handovers);}
private static String jsonHandovers(List<Handover> list){return "["+String.join(",",list.stream().map(Handover::json).toList())+"]";}
private static Asset findAsset(long id){return assets.stream().filter(a->a.id==id).findFirst().orElse(null);}
private static long number(String value){try{return Long.parseLong(value);}catch(Exception ex){return -1;}}
private static long nextAssetId(){return assets.stream().mapToLong(a->a.id).max().orElse(0)+1;}
private static long nextHandoverId(){return handovers.stream().mapToLong(h->h.id).max().orElse(0)+1;}
private static boolean blank(String value){return value==null||value.isBlank();}
private static String clean(String value){return value==null?"":value.trim();}
private static String value(Map<String,String> fields,String key,String fallback){String result=clean(fields.get(key));return result.isEmpty()?fallback:result;}
private static boolean validDate(String value){try{return LocalDate.parse(value).toString().equals(value);}catch(DateTimeParseException ex){return false;}}
private static String escape(String value){
if(value==null)return "";
StringBuilder result=new StringBuilder();
for(char c:value.toCharArray()){
switch(c){
case '"':result.append("\\\"");break;
case '\\':result.append("\\\\");break;
case '\b':result.append("\\b");break;
case '\f':result.append("\\f");break;
case '\n':result.append("\\n");break;
case '\r':result.append("\\r");break;
case '\t':result.append("\\t");break;
default:if(c<32)result.append(String.format("\\u%04x",(int)c));else result.append(c);
}
}
return result.toString();
}
private static void seed(){
assets.clear();
handovers.clear();
assets.add(new Asset(1,"Canon EOS 200D Camera","Media","MDC-014","Good","Media Room","Aarav Mehta","Assigned"));
assets.add(new Asset(2,"JBL PartyBox Speaker","Events","EVT-008","Excellent","Store Room A","Unassigned","Available"));
assets.add(new Asset(3,"Robotics Toolkit","Technical","TEC-021","Fair","Innovation Lab","Ishita Rao","Assigned"));
assets.add(new Asset(4,"Club Banner Set","Branding","BRD-003","Good","Store Room B","Unassigned","Available"));
handovers.add(new Handover(1,1,"Aarav Mehta","Diya Nair","Photography Club","2026-09-25","Return with charged battery and SD card.","Good","Pending approval","2026-09-21"));
handovers.add(new Handover(2,3,"Ishita Rao","Kabir Shah","Robotics Club","2026-09-19","Kit is complete except one Allen key.","Fair","Completed","2026-09-15"));
}
static class Asset{
long id;
String name,category,code,condition,location,holder,status;
Asset(long id,String name,String category,String code,String condition,String location,String holder,String status){
this.id=id;this.name=name;this.category=category;this.code=code;this.condition=condition;this.location=location;this.holder=holder;this.status=status;
}
String json(){return "{\"id\":"+id+",\"name\":\""+escape(name)+"\",\"category\":\""+escape(category)+"\",\"code\":\""+escape(code)+"\",\"condition\":\""+escape(condition)+"\",\"location\":\""+escape(location)+"\",\"holder\":\""+escape(holder)+"\",\"status\":\""+escape(status)+"\"}";}
}
static class Handover{
long id,assetId;
String from,to,club,dueDate,notes,condition,status,createdAt;
Handover(long id,long assetId,String from,String to,String club,String dueDate,String notes,String condition,String status,String createdAt){
this.id=id;this.assetId=assetId;this.from=from;this.to=to;this.club=club;this.dueDate=dueDate;this.notes=notes;this.condition=condition;this.status=status;this.createdAt=createdAt;
}
String json(){return "{\"id\":"+id+",\"assetId\":"+assetId+",\"from\":\""+escape(from)+"\",\"to\":\""+escape(to)+"\",\"club\":\""+escape(club)+"\",\"dueDate\":\""+escape(dueDate)+"\",\"notes\":\""+escape(notes)+"\",\"condition\":\""+escape(condition)+"\",\"status\":\""+escape(status)+"\",\"createdAt\":\""+escape(createdAt)+"\"}";}
}
}
