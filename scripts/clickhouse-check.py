import clickhouse_connect
import os

if __name__ == '__main__':
    host = os.getenv('CLICKHOUSE_HOST', 'fhtufpiu4m.asia-southeast1.gcp.clickhouse.cloud')
    user = os.getenv('CLICKHOUSE_USER', 'default')
    password = os.getenv('CLICKHOUSE_PASSWORD', '')

    client = clickhouse_connect.get_client(
        host=host,
        user=user,
        password=password,
        secure=True
    )

    rows = client.query(
        """
        SELECT ts, event_type, user_id, incident_id, payout_request_id, status
        FROM lasthope.payout_events
        ORDER BY ts DESC
        LIMIT 20
        """
    ).result_rows

    print('Latest payout events:')
    for row in rows:
        print(row)
