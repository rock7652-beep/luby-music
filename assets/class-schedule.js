/* 下一期班表的唯一來源：三個報名頁、名額管理與報名檢查共用。
 * 每班預設 6 位；個別班可用 seats 指定不同的預設剩餘名額（0＝額滿）。後台調整過的班級以後台為準。
 * 名額以「開課日＋星期＋時間＋老師」對應班級，換新一期班表後會自動重新計算。 */
globalThis.LUBY_DEFAULT_SEATS=6;
globalThis.LUBY_CLASSES=[
{"id":1,"name":"吉他初級","level":"初級","day":"週一","time":"19:00","startDate":"1/4","endDate":"2/22","teacher":"張鈺君","lessons":7,"price":3150},
{"id":2,"name":"吉他中級 #2","level":"中級","day":"週一","time":"20:00","startDate":"1/4","endDate":"2/22","teacher":"張鈺君","lessons":7,"price":3850},
{"id":3,"name":"進階彈唱 #6","level":"進階彈唱","day":"週一","time":"21:00","startDate":"1/4","endDate":"2/22","teacher":"張鈺君","lessons":7,"price":4200},
{"id":4,"name":"吉他初級","level":"初級","day":"週二","time":"18:00","startDate":"1/5","endDate":"2/23","teacher":"張鈺君","lessons":7,"price":3150},
{"id":5,"name":"進階彈唱 #5","level":"進階彈唱","day":"週二","time":"19:00","startDate":"1/5","endDate":"2/23","teacher":"詹俊皓","lessons":7,"price":4200},
{"id":6,"name":"進階彈唱 #6","level":"進階彈唱","day":"週二","time":"19:00","startDate":"1/5","endDate":"2/23","teacher":"吳興儒","lessons":7,"price":4200},
{"id":7,"name":"樂理編曲 #5","level":"樂理編曲","day":"週二","time":"19:00","startDate":"1/5","endDate":"2/23","teacher":"張鈺君","lessons":7,"price":4550},
{"id":8,"name":"進階彈唱 #5","level":"進階彈唱","day":"週二","time":"20:00","startDate":"1/5","endDate":"2/23","teacher":"張鈺君","lessons":7,"price":4200},
{"id":9,"name":"吉他入門","level":"入門","day":"週二","time":"21:00","startDate":"1/5","endDate":"2/23","teacher":"曾筠藩","lessons":7,"price":3150,"seats":0},
{"id":10,"name":"吉他中級 #2","level":"中級","day":"週三","time":"18:00","startDate":"1/6","endDate":"2/24","teacher":"張鈺君","lessons":7,"price":3850},
{"id":11,"name":"吉他中級 #1","level":"中級","day":"週三","time":"19:00","startDate":"1/6","endDate":"2/24","teacher":"張鈺君","lessons":7,"price":3850},
{"id":12,"name":"進階彈唱 #4","level":"進階彈唱","day":"週三","time":"20:00","startDate":"1/6","endDate":"2/24","teacher":"張鈺君","lessons":7,"price":4200},
{"id":13,"name":"樂理編曲 #8","level":"樂理編曲","day":"週三","time":"20:00","startDate":"1/6","endDate":"2/24","teacher":"吳興儒","lessons":7,"price":4550},
{"id":14,"name":"吉他中級 #3","level":"中級","day":"週三","time":"21:00","startDate":"1/6","endDate":"2/24","teacher":"張鈺君","lessons":7,"price":3850},
{"id":15,"name":"吉他入門","level":"入門","day":"週四","time":"19:00","startDate":"1/7","endDate":"2/25","teacher":"張鈺君","lessons":7,"price":3150},
{"id":16,"name":"吉他中級 #1","level":"中級","day":"週四","time":"19:00","startDate":"1/7","endDate":"2/25","teacher":"詹俊皓","lessons":7,"price":3850},
{"id":17,"name":"樂理編曲 #5","level":"樂理編曲","day":"週四","time":"19:00","startDate":"1/7","endDate":"2/25","teacher":"吳興儒","lessons":7,"price":4550},
{"id":18,"name":"吉他初級","level":"初級","day":"週四","time":"20:00","startDate":"1/7","endDate":"2/25","teacher":"吳興儒","lessons":7,"price":3150},
{"id":19,"name":"進階彈唱 #4","level":"進階彈唱","day":"週四","time":"20:00","startDate":"1/7","endDate":"2/25","teacher":"張鈺君","lessons":7,"price":4200},
{"id":20,"name":"進階彈唱 #6","level":"進階彈唱","day":"週四","time":"20:00","startDate":"1/7","endDate":"2/25","teacher":"詹俊皓","lessons":7,"price":4200},
{"id":21,"name":"吉他中級 #2","level":"中級","day":"週五","time":"19:00","startDate":"1/8","endDate":"2/26","teacher":"吳興儒","lessons":7,"price":3850},
{"id":22,"name":"進階彈唱 #1","level":"進階彈唱","day":"週五","time":"19:00","startDate":"1/8","endDate":"2/26","teacher":"張鈺君","lessons":7,"price":4200},
{"id":23,"name":"樂理編曲 #7","level":"樂理編曲","day":"週五","time":"20:00","startDate":"1/8","endDate":"2/26","teacher":"張鈺君","lessons":7,"price":4550},
{"id":24,"name":"樂理編曲 #5","level":"樂理編曲","day":"週六","time":"10:00","startDate":"1/9","endDate":"2/27","teacher":"張鈺君","lessons":7,"price":4550},
{"id":25,"name":"樂理編曲 #5","level":"樂理編曲","day":"週六","time":"11:00","startDate":"1/9","endDate":"2/27","teacher":"張鈺君","lessons":7,"price":4550},
{"id":26,"name":"吉他中級 #4","level":"中級","day":"週六","time":"12:00","startDate":"1/9","endDate":"2/27","teacher":"張鈺君","lessons":7,"price":3850},
{"id":27,"name":"樂理編曲 #1","level":"樂理編曲","day":"週六","time":"12:00","startDate":"1/9","endDate":"2/27","teacher":"吳興儒","lessons":7,"price":4550},
{"id":28,"name":"進階彈唱 #1","level":"進階彈唱","day":"週六","time":"13:00","startDate":"1/9","endDate":"2/27","teacher":"張鈺君","lessons":7,"price":4200},
{"id":29,"name":"進階彈唱 #3","level":"進階彈唱","day":"週六","time":"13:00","startDate":"1/9","endDate":"2/27","teacher":"吳興儒","lessons":7,"price":4200},
{"id":30,"name":"吉他中級 #2","level":"中級","day":"週六","time":"14:00","startDate":"1/9","endDate":"2/27","teacher":"曾筠藩","lessons":7,"price":3850},
{"id":31,"name":"吉他入門","level":"入門","day":"週六","time":"15:00","startDate":"1/9","endDate":"2/27","teacher":"曾筠藩","lessons":7,"price":3150},
{"id":32,"name":"吉他初級","level":"初級","day":"週六","time":"15:00","startDate":"1/9","endDate":"2/27","teacher":"張鈺君","lessons":7,"price":3150},
{"id":33,"name":"吉他中級 #1","level":"中級","day":"週六","time":"16:00","startDate":"1/9","endDate":"2/27","teacher":"曾筠藩","lessons":7,"price":3850},
{"id":34,"name":"吉他中級 #2","level":"中級","day":"週六","time":"16:00","startDate":"1/9","endDate":"2/27","teacher":"張鈺君","lessons":7,"price":3850},
{"id":35,"name":"吉他中級 #3","level":"中級","day":"週六","time":"17:00","startDate":"1/9","endDate":"2/27","teacher":"曾筠藩","lessons":7,"price":3850},
{"id":36,"name":"寒期A（每天 2 堂）","level":"寒期班","type":"winter","day":"週二、週四","time":"15:00","startDate":"1/21","endDate":"2/2","teacher":"張鈺君","lessons":8,"price":3600},
{"id":37,"name":"寒期B（每天 2 堂）","level":"寒期班","type":"winter","day":"週三、週五","time":"14:00","startDate":"1/22","endDate":"2/3","teacher":"吳興儒","lessons":8,"price":3600}
];
globalThis.LUBY_CLASS_KEY=c=>[c.startDate,c.day,c.time,c.teacher].join('|');
